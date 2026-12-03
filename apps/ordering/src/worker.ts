import {iconResponse,type IconConfig} from '@koefteman/branding/icons';
import {logoResponse} from '@koefteman/branding/logo';
import {renderMessage,type MessageRef} from '@koefteman/messages/render';
import {mailHtml} from '@koefteman/messages/mail';
import {confirmationMail,newsletterFrom,newsletterLinks,type NewsletterSender} from './newsletterMail';
import {isRafflePath,isStudentOfferHost,studentOfferRoute,withRaffleMeta,withStudentOfferMeta} from './schueler';
import {guardianLinks,guardianMail} from './guardianMail';
import {storefrontResponse,type EdgeCache,type WaitUntil} from './storefrontEdge';
import {DIGITAL_RECEIPT_PATH,RECEIPT_PAGE_HEADERS,isDigitalReceiptPath} from './digitalReceipt';

interface Env {
  ASSETS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  PAYPAL_CLIENT_ID: string;
  PAYPAL_CLIENT_SECRET: string;
  PAYPAL_WEBHOOK_ID: string;
  PAYPAL_PARTNER_ID: string;
  PAYPAL_PARTNER_ATTRIBUTION_ID: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  RECONCILIATION_ENABLED?: string;
  NOTIFICATION_RETRY_ENABLED?: string;
  OPS_ALERTS_ENABLED?: string;
  RESEND_API_KEY?: string;
  HEALTH_TOKEN?: string;
  PAYMENT_MODE?: string;
  GOOGLE_MAPS_API_KEY?: string;
  AUTH_OAUTH_PROVIDERS?: string;
  SMS_PROVIDER?: string;
  SMS_API_KEY?: string;
  SMS_SENDER?: string;
  // Newsletter (docs/KUNDEN_NEWSLETTER.md): platform sender ("Name <address>") of the confirmation e-mail for restaurants
  // without a sender on their own verified domain. Mails go out through RESEND_API_KEY.
  NEWSLETTER_FROM?: string;
}

// DEV-017: one JSON log line per API request and per cron job. Only allowlisted fields are written and
// every string must look like an id or a code, so no customer data (no `@`), token, signature, key or
// provider body can reach the log. Ids are kept: they let a human find the row, they identify nobody.
const LOG_FIELDS=new Set(['requestId','route','method','status','outcome','errorClass','errorName','reason','tenantId','provider','ms','job','counts','released','payee','attemptId','reference']);
const LOG_VALUE=/^[A-Za-z0-9_.:\/-]{1,80}$/;
const LOG_SECRET=/^(sk|rk|pk|whsec)_|^ey[A-Za-z0-9_-]{8,}|^[0-9a-f]{40,}$/i;
function logValue(key:string,value:unknown):unknown{
 if(value===null||typeof value==='boolean')return value;
 if(typeof value==='number')return Number.isFinite(value)?value:null;
 if(key==='counts'&&value&&typeof value==='object'){
  const counts:Record<string,number>={};
  for(const [k,v] of Object.entries(value))if(/^[A-Za-z0-9_]{1,64}$/.test(k)&&Number.isInteger(v))counts[k]=v as number;
  return counts;
 }
 if(key==='tenantId')return isUuid(value)?value:'[redacted]';
 return typeof value==='string'&&LOG_VALUE.test(value)&&!LOG_SECRET.test(value)?value:'[redacted]';
}
function logEvent(level:'info'|'warn'|'error',event:string,fields:Record<string,unknown>={}){
 const line:Record<string,unknown>={event,level};
 for(const [key,value] of Object.entries(fields))if(LOG_FIELDS.has(key)&&value!==undefined)line[key]=logValue(key,value);
 (level==='error'?console.error:level==='warn'?console.warn:console.log)(JSON.stringify(line));
}
const errorName=(error:unknown)=>error instanceof Error?error.name:typeof error;

// Error class of a response for the request log line; set where the handler knows why it failed.
const responseErrors=new WeakMap<Response,string>();
// Tenant of the request, once a handler has validated it.
const requestTenants=new WeakMap<Request,string>();

function json(body: unknown, status = 200, errorClass?: string) {
  const response = new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (errorClass) responseErrors.set(response, errorClass);
  return response;
}

async function db(env: Env, path: string, init?: RequestInit) {
  const base = env.SUPABASE_URL?.replace(/\/+$/, '');
  if (!base || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Supabase server configuration is missing.');
  return fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}


// F-12: malformed input is a client error (4xx), never an outage-looking 503.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECKOUT_TOKEN=/^[0-9a-f]{64}$/;
function isUuid(value:unknown):value is string{return typeof value==='string'&&UUID.test(value)}

type Attempt = {id:string;status:string;amountCents:number;currency:string;providerAccount:string;providerReference:string|null;approvalUrl:string|null;customerEmail:string|null;mayInitiate:boolean};
// Stripe's minimum session lifetime (30 min) plus one minute of clock skew; the guest window is shorter (F-10).
const STRIPE_SESSION_SECONDS=1800+60;
async function rpc(env:Env,name:string,body:unknown,signal?:AbortSignal):Promise<Response>{
 const base=env.SUPABASE_URL.replace(/\/+$/,'');
 return fetch(`${base}/rest/v1/rpc/${name}`,{method:'POST',headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,'content-type':'application/json'},body:JSON.stringify(body),signal});
}
async function claim(req:Request,env:Env,provider:'stripe'|'paypal'){
 const body=await req.json().catch(()=>null) as {orderId?:string;tenantId?:string;checkoutToken?:string}|null;
 if(!body?.orderId||!body.tenantId||!body.checkoutToken)return {error:json({error:'Checkout-Berechtigung fehlt.'},403,'unauthorized')};
 if(!isUuid(body.orderId)||!isUuid(body.tenantId))return {error:json({error:'Ungültige Checkout-Anfrage.'},400,'invalid_input')};
 requestTenants.set(req,body.tenantId);
 if(typeof body.checkoutToken!=='string'||!CHECKOUT_TOKEN.test(body.checkoutToken))
  return {error:json({error:'Checkout nicht autorisiert oder abgelaufen.'},403,'unauthorized')};
 let attempt:Attempt|null;
 try{
  const result=await rpc(env,'claim_checkout_attempt_v1',{p_order_id:body.orderId,p_tenant_id:body.tenantId,p_token:body.checkoutToken,p_provider:provider});
  // PostgREST answers 400 for input the database rejects; other failures are on our side.
  if(result.status===400)return {error:json({error:'Ungültige Checkout-Anfrage.'},400,'invalid_input')};
  if(!result.ok)return {error:json({error:'Checkout-Autorisierung nicht verfügbar.'},503,'db_unavailable')};
  attempt=await result.json() as Attempt|null;
 }catch{return {error:json({error:'Checkout-Autorisierung nicht verfügbar.'},503,'db_unavailable')}}
 if(!attempt)return {error:json({error:'Checkout nicht autorisiert oder abgelaufen.'},403,'unauthorized')};
 return {attempt,orderId:body.orderId,tenantId:body.tenantId};
}
async function saveAttempt(env:Env,id:string,reference:string,url:string){
 try{
  const res=await rpc(env,'complete_checkout_attempt_v1',{p_attempt_id:id,p_reference:reference,p_url:url});
  return res.ok && await res.json()===true;
 }catch{return false}
}

// Abuse protection (docs/MISSBRAUCHSSCHUTZ.md): consume_rate_limit_v1 counts this request against the limits of
// the action per client address. The address is the one Cloudflare reports (cf-connecting-ip, set by Cloudflare,
// not by the browser); it is hashed in the database and never logged. Without an address (local development) or
// when the limiter is unreachable the request goes on: the limit must never block customers on its own outage.
const RATE_LIMITED='Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.';
async function rateLimited(req:Request,env:Env,action:'checkout_start'|'address_lookup'):Promise<Response|null>{
 const ip=req.headers.get('cf-connecting-ip');
 if(!ip)return null;
 try{
  const res=await rpc(env,'consume_rate_limit_v1',{p_action:action,p_client_ip:ip});
  const verdict=res.ok?await res.json() as {allowed?:unknown;retryAfterSeconds?:unknown}:null;
  if(!verdict||verdict.allowed!==false){
   if(!verdict)logEvent('warn','rate_limit_unavailable',{reason:action,status:res.status});
   return null;
  }
  const wait=Number.isInteger(verdict.retryAfterSeconds)&&(verdict.retryAfterSeconds as number)>0?verdict.retryAfterSeconds as number:60;
  const response=json({error:RATE_LIMITED,code:'rate_limited',retryAfterSeconds:wait},429,'rate_limited');
  response.headers.set('retry-after',String(wait));
  return response;
 }catch(error){logEvent('warn','rate_limit_unavailable',{reason:action,errorName:errorName(error)});return null}
}

async function tenantName(env:Env,tenantId:string){
 try{
  const res=await db(env,`tenants?id=eq.${encodeURIComponent(tenantId)}&select=name&limit=1`);
  if(!res.ok)return undefined;
  return (await res.json() as Array<{name:string}>)[0]??null;
 }catch{return undefined}
}

async function createCheckout(req: Request, env: Env) {
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 const limited=await rateLimited(req,env,'checkout_start');
 if(limited)return limited;
 const claimed=await claim(req,env,'stripe');
 if(claimed.error)return claimed.error;
 const {attempt,orderId,tenantId}=claimed;
 if(!attempt||!orderId||!tenantId)return json({error:'Unauthorized'},403,'unauthorized');
 if(attempt.approvalUrl&&attempt.providerReference)return json({url:attempt.approvalUrl});
 if(attempt.status!=='reserved'||attempt.mayInitiate!==true)return json({error:'Checkout wird bereits gestartet. Bitte kurz warten und erneut prüfen.'},409,'conflict');
 const tenant=await tenantName(env,tenantId);
 if(tenant===undefined)return json({error:'Restaurant konnte nicht geladen werden.'},502,'db_unavailable');
 if(!tenant)return json({error:'Restaurant fehlt.'},404,'not_found');
 const origin=new URL(req.url).origin;
 const form=new URLSearchParams();
 form.set('mode','payment');
 form.set('line_items[0][price_data][currency]',attempt.currency.toLowerCase());
 form.set('line_items[0][price_data][unit_amount]',String(attempt.amountCents));
 form.set('line_items[0][price_data][product_data][name]',`Bestellung bei ${tenant.name}`);
 form.set('line_items[0][quantity]','1');
 form.set('success_url',`${origin}/?payment=success&order=${encodeURIComponent(orderId)}&session_id={CHECKOUT_SESSION_ID}`);
 form.set('cancel_url',`${origin}/?payment=cancelled&order=${encodeURIComponent(orderId)}`);
 form.set('expires_at',String(Math.floor(Date.now()/1000)+STRIPE_SESSION_SECONDS));
 form.set('metadata[order_id]',orderId);
 form.set('metadata[tenant_id]',tenantId);
 form.set('payment_intent_data[metadata][order_id]',orderId);
 form.set('payment_intent_data[metadata][tenant_id]',tenantId);
 if(attempt.customerEmail)form.set('customer_email',attempt.customerEmail);
 // A lost response leaves the attempt reserved; reconciliation recovers it, never a second session.
 let response:Response,session:{id?:string;url?:string};
 try{
  response=await fetch('https://api.stripe.com/v1/checkout/sessions',{
   method:'POST',headers:{authorization:`Bearer ${env.STRIPE_SECRET_KEY}`,'stripe-account':attempt.providerAccount,
   'idempotency-key':attempt.id,'content-type':'application/x-www-form-urlencoded'},body:form});
  session=await response.json() as {id?:string;url?:string};
 }catch{return json({error:'Stripe Checkout konnte nicht gestartet werden.'},502,'provider_unavailable')}
 if(!response.ok||!session.id||!session.url)
  return json({error:'Stripe Checkout konnte nicht gestartet werden.'},502,response.status>=500||response.ok?'provider_unavailable':'provider_rejected');
 if(!await saveAttempt(env,attempt.id,session.id,session.url))return json({error:'Checkout-Zustand konnte nicht gesichert werden.'},503,'db_unavailable');
 return json({url:session.url});
}

function unhex(value:string){
  if(!/^[0-9a-f]{64}$/i.test(value)) return null;
  return new Uint8Array(value.match(/../g)!.map(b=>parseInt(b,16)));
}
// F-09: during a secret roll Stripe sends one v1 per active secret, in any order. Every v1 is
// checked with crypto.subtle.verify (constant time); t must be numeric so the tolerance applies.
async function verifyStripeSignature(payload:string, header:string, secret:string) {
  const timestamps:string[]=[], signatures:BufferSource[]=[];
  for(const part of header.split(',')){
    const i=part.indexOf('=');
    if(i<0) continue;
    const name=part.slice(0,i).trim(), value=part.slice(i+1).trim();
    if(name==='t') timestamps.push(value);
    else if(name==='v1'){const bytes=unhex(value); if(bytes) signatures.push(bytes);}
  }
  if(timestamps.length!==1||!/^\d+$/.test(timestamps[0])||!signatures.length||signatures.length>8) return false;
  const timestamp=timestamps[0];
  if(Math.abs(Date.now()/1000-Number(timestamp))>300) return false;
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const data=new TextEncoder().encode(`${timestamp}.${payload}`);
  for(const signature of signatures) if(await crypto.subtle.verify('HMAC',key,signature,data)) return true;
  return false;
}

// F-04: a verified event that can never be applied is acknowledged with 2xx and a structured log
// line, because a 4xx makes Stripe and PayPal retry for days and Stripe may disable the endpoint.
// 5xx is reserved for transient failures. Only an unknown reference is routine noise; every other
// reason needs a human (mismatch, legacy order to reconcile by hand, misconfigured endpoint).
type WebhookEvent={eventId?:string;eventType?:string;account?:string;reference?:string;amountCents?:number;currency?:string;orderHint?:string};
type CompleteWebhookEvent=WebhookEvent&{eventId:string;account:string;reference:string;amountCents:number;currency:string};
function ignoreWebhook(provider:'stripe'|'paypal',reason:string,e:WebhookEvent){
  const alert=reason!=='unknown_reference';
  const line=JSON.stringify({event:'checkout_webhook_ignored',provider,reason,alert,eventId:e.eventId??null,eventType:e.eventType??null,
   account:e.account??null,reference:e.reference??null,amountCents:e.amountCents??null,currency:e.currency??null,orderHint:e.orderHint??null});
  if(alert) console.error(line); else console.warn(line);
  return json({received:true,ignored:reason});
}
async function explainWebhookEvent(env:Env,provider:'stripe'|'paypal',e:WebhookEvent){
  try{
    const res=await rpc(env,'explain_checkout_event_v1',{p_provider:provider,p_account:e.account,p_reference:e.reference,
     p_amount_cents:e.amountCents,p_currency:e.currency});
    const reason=res.ok?await res.json():null;
    if(typeof reason==='string'&&/^[a-z_]{1,64}$/.test(reason)) return reason;
  }catch{}
  return 'unclassified';
}
async function applyWebhookEvent(env:Env,provider:'stripe'|'paypal',e:CompleteWebhookEvent,status:string){
  let applied:unknown;
  try{
    const res=await rpc(env,'apply_checkout_event_v2',{p_provider:provider,p_account:e.account,
     p_event_id:e.eventId,p_reference:e.reference,p_amount_cents:e.amountCents,
     p_currency:e.currency,p_new_status:status,p_source:'webhook'});
    if(!res.ok) return json({error:'Webhook could not be processed'},503,'db_unavailable');
    applied=await res.json();
  }catch{return json({error:'Webhook could not be processed'},503,'db_unavailable')}
  if(applied===true) return json({received:true});
  return ignoreWebhook(provider,await explainWebhookEvent(env,provider,e),e);
}

async function stripeWebhook(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 const raw=await req.text(),signature=req.headers.get('stripe-signature')??'';
 if(!env.STRIPE_WEBHOOK_SECRET)return json({error:'Invalid signature'},400,'config_missing');
 if(!await verifyStripeSignature(raw,signature,env.STRIPE_WEBHOOK_SECRET))return json({error:'Invalid signature'},400,'invalid_signature');
 let event:{id?:string;type?:string;account?:string;data?:{object?:{id?:string;amount_total?:number;currency?:string;payment_status?:string;metadata?:{order_id?:unknown}}}};
 try{event=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400,'invalid_input')}
 if(!['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed'].includes(event.type??''))
  return json({received:true});
 const session=event.data?.object;
 const orderHint=session?.metadata?.order_id;
 const e={eventId:event.id,eventType:event.type,account:event.account,reference:session?.id,amountCents:session?.amount_total,
  currency:session?.currency,orderHint:typeof orderHint==='string'?orderHint:undefined};
 // An account endpoint instead of a Connect endpoint delivers events without `account`.
 if(!event.account)return ignoreWebhook('stripe','missing_account',e);
 if(!event.id||!session?.id||!Number.isInteger(session.amount_total)||!session.currency)return ignoreWebhook('stripe','incomplete_event',e);
 const status=event.type==='checkout.session.async_payment_failed'?'failed':
  event.type==='checkout.session.async_payment_succeeded'||session.payment_status==='paid'?'paid':'pending';
 const response=await applyWebhookEvent(env,'stripe',{...e,eventId:event.id,account:event.account,reference:session.id,
  amountCents:session.amount_total!,currency:session.currency},status);
 if(status==='paid'&&response.status===200&&!(await response.clone().json().catch(()=>({})) as {ignored?:string}).ignored)
  await recordPaymentFingerprint(env,'stripe',session.id,await stripeCardFingerprint(env,event.account,session.id));
 return response;
}

// Fraud signals (docs/BETRUGSSIGNALE.md): the card fingerprint of a paid Stripe Checkout Session or the PayPal payer id,
// stored by the database only as an HMAC for the new-customer and referral checks. Best effort: a failure is logged as
// payment_fingerprint_skipped and changes nothing about the payment.
async function recordPaymentFingerprint(env:Env,provider:'stripe'|'paypal',reference:string,fingerprint:unknown){
 if(typeof fingerprint!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(fingerprint))return;
 const skipped=(reason:string)=>console.warn(JSON.stringify({event:'payment_fingerprint_skipped',provider,reason}));
 try{const res=await rpc(env,'record_payment_fingerprint_v1',{p_provider:provider,p_reference:reference,p_fingerprint:fingerprint});if(!res.ok)skipped(`db_${res.status}`)}
 catch{skipped('db_unavailable')}
}
// The Checkout Session event carries no card details; the session's charge does (payment_method_details.card).
async function stripeCardFingerprint(env:Env,account:string,sessionId:string):Promise<unknown>{
 if(!env.STRIPE_SECRET_KEY)return null;
 try{
  const {response,body}=await stripeGet(env,account,`checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=payment_intent.latest_charge`);
  return response.ok?body?.payment_intent?.latest_charge?.payment_method_details?.card?.fingerprint:null;
 }catch{return null}
}

// PAYMENT_MODE (wrangler.jsonc vars) selects sandbox or live for both providers. An unset or
// unknown mode, or a Stripe key from the other mode, fails closed before any provider call.
function paymentConfigError(env:Env){
 const mode=env.PAYMENT_MODE;
 if(mode!=='test'&&mode!=='live')return 'PAYMENT_MODE must be test or live';
 if(env.STRIPE_SECRET_KEY&&!new RegExp(`^[rs]k_${mode}_`).test(env.STRIPE_SECRET_KEY))return 'STRIPE_SECRET_KEY does not match PAYMENT_MODE';
 return null;
}
const platformPayPalReady=(env:Env)=>Boolean(env.PAYPAL_CLIENT_ID&&env.PAYPAL_CLIENT_SECRET&&env.PAYPAL_PARTNER_ATTRIBUTION_ID);
// Which providers this Worker can start a checkout with: booleans only, no key or account id. The shop
// offers a provider only when this and the tenant's connected integration (get_checkout_payment_methods_v1) agree.
// With ?tenant= PayPal also counts the tenant's own direct-mode credentials for this PAYMENT_MODE.
async function checkoutProviders(env:Env,url:URL){
 const ready=!paymentConfigError(env),tenantId=url.searchParams.get('tenant');
 let paypal=ready&&platformPayPalReady(env);
 if(ready&&isUuid(tenantId)){const direct=await paypalDirectReady(env,tenantId);paypal=direct===null?platformPayPalReady(env):direct===true}
 return {stripe:ready&&Boolean(env.STRIPE_SECRET_KEY),paypal};
}
// Whether the tenant's own direct-mode app counts for this PAYMENT_MODE, without the secret leaving the database:
// true/false for a direct-mode tenant, null for any other tenant, undefined when the lookup failed.
async function paypalDirectReady(env:Env,tenantId:string):Promise<boolean|null|undefined>{
 try{
  const res=await rpc(env,'paypal_direct_ready_v1',{p_tenant_id:tenantId,p_environment:paypalEnvironment(env)});
  if(!res.ok)return undefined;
  const ready=await res.json();
  return typeof ready==='boolean'?ready:null;
 }catch{return undefined}
}
const isPaymentPath=(path:string)=>path.startsWith('/api/stripe/')||path.startsWith('/api/paypal/');
const paypalBase=(env:Env)=>env.PAYMENT_MODE==='live'?'https://api-m.paypal.com':'https://api-m.sandbox.paypal.com';
const paypalEnvironment=(env:Env)=>env.PAYMENT_MODE==='live'?'live':'sandbox';

// PayPal app of one checkout. Direct mode: the tenant's own REST app (stored in the admin, secret in Vault),
// paying into the tenant's own account; partner mode: the platform app acting for the merchant.
type PayPalAuth={direct:boolean;clientId:string;clientSecret:string;webhookId:string};
function platformPayPalAuth(env:Env):PayPalAuth|null{
 return env.PAYPAL_CLIENT_ID&&env.PAYPAL_CLIENT_SECRET?{direct:false,clientId:env.PAYPAL_CLIENT_ID,clientSecret:env.PAYPAL_CLIENT_SECRET,webhookId:env.PAYPAL_WEBHOOK_ID??''}:null;
}
// undefined: lookup failed (retryable); null: no usable credentials. Direct credentials verified for the other
// environment (sandbox vs. live) never count and never fall back to the platform app.
async function paypalAuth(env:Env,tenantId:string):Promise<PayPalAuth|null|undefined>{
 let direct:{environment?:unknown;clientId?:unknown;clientSecret?:unknown;webhookId?:unknown}|null;
 try{
  const res=await rpc(env,'paypal_direct_credentials_v1',{p_tenant_id:tenantId});
  if(!res.ok)return undefined;
  direct=await res.json();
 }catch{return undefined}
 if(!direct||typeof direct!=='object')return platformPayPalAuth(env);
 if(direct.environment!==paypalEnvironment(env)||typeof direct.clientId!=='string'||typeof direct.clientSecret!=='string'||
  !direct.clientId||!direct.clientSecret)return null;
 return {direct:true,clientId:direct.clientId,clientSecret:direct.clientSecret,webhookId:typeof direct.webhookId==='string'?direct.webhookId:''};
}

async function paypalAccessToken(env: Env, auth: PayPalAuth, signal?: AbortSignal) {
  const credentials = btoa(`${auth.clientId}:${auth.clientSecret}`);
  const response = await fetch(`${paypalBase(env)}/v1/oauth2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
    signal,
  });
  const data = await response.json() as { access_token?: string; error_description?: string };
  if (!response.ok || !data.access_token) throw new Error(data.error_description ?? 'PayPal access token could not be created.');
  return data.access_token;
}

function paypalBase64url(value:string){return btoa(value).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_')}
// Partner mode only: the platform app acts for the merchant. Direct mode calls PayPal as the merchant itself.
function paypalAuthAssertion(auth:PayPalAuth,merchantId:string):Record<string,string>{
 return auth.direct?{}:{'paypal-auth-assertion':`${paypalBase64url(JSON.stringify({alg:'none'}))}.${paypalBase64url(JSON.stringify({iss:auth.clientId,payer_id:merchantId}))}.`};
}
// Which account a PayPal order belongs to. Partner mode: the order's payee must be the bound merchant. Direct mode:
// the tenant's own app created the order, so its payee is that app's owner by construction; the attempt is bound
// to the app (its client ID is the account) and the stored order ID, and the payee PayPal reports is only logged,
// with the checkout attempt and the PayPal order it belongs to.
function paypalOrderBound(auth:PayPalAuth,account:string,payee:unknown,fields:{tenantId:string;attemptId:string;reference:string}){
 if(!auth.direct)return payee===account;
 logEvent('info','paypal_direct_payee',{provider:'paypal',payee:typeof payee==='string'?payee:null,...fields});
 return account===auth.clientId;
}
// I-6: the header is only sent with a configured value, never as the string "undefined".
function paypalPartnerHeaders(env:Env,auth:PayPalAuth):Record<string,string>{return !auth.direct&&env.PAYPAL_PARTNER_ATTRIBUTION_ID?{'paypal-partner-attribution-id':env.PAYPAL_PARTNER_ATTRIBUTION_ID}:{}}

async function createPayPalCheckout(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 const limited=await rateLimited(req,env,'checkout_start');
 if(limited)return limited;
 const claimed=await claim(req,env,'paypal');
 if(claimed.error)return claimed.error;
 const {attempt,orderId,tenantId}=claimed;
 if(!attempt||!orderId||!tenantId)return json({error:'Unauthorized'},403,'unauthorized');
 if(attempt.approvalUrl&&attempt.providerReference)return json({url:attempt.approvalUrl});
 if(attempt.status!=='reserved'||attempt.mayInitiate!==true)return json({error:'Checkout wird bereits gestartet. Bitte kurz warten und erneut prüfen.'},409,'conflict');
 const auth=await paypalAuth(env,tenantId);
 if(auth===undefined)return json({error:'PayPal-Konfiguration konnte nicht geladen werden.'},503,'db_unavailable');
 if(!auth||(!auth.direct&&!env.PAYPAL_PARTNER_ATTRIBUTION_ID))return json({error:'PayPal-Konfiguration fehlt.'},503,'config_missing');
 const tenant=await tenantName(env,tenantId);
 if(tenant===undefined)return json({error:'Restaurant konnte nicht geladen werden.'},502,'db_unavailable');
 if(!tenant)return json({error:'Restaurant fehlt.'},404,'not_found');
 try{
  const token=await paypalAccessToken(env,auth),origin=new URL(req.url).origin;
  const response=await fetch(`${paypalBase(env)}/v2/checkout/orders`,{method:'POST',
   headers:{authorization:`Bearer ${token}`,'content-type':'application/json',
    'paypal-request-id':attempt.id,...paypalPartnerHeaders(env,auth),
    ...paypalAuthAssertion(auth,attempt.providerAccount),prefer:'return=representation'},
   // Direct mode: the payee is the app's own account; the return and reconciliation still check it.
   body:JSON.stringify({intent:'CAPTURE',purchase_units:[{reference_id:orderId,custom_id:orderId,
    description:`Bestellung bei ${tenant.name}`,...(auth.direct?{}:{payee:{merchant_id:attempt.providerAccount}}),
    amount:{currency_code:attempt.currency,value:(attempt.amountCents/100).toFixed(2)}}],
    payment_source:{paypal:{experience_context:{user_action:'PAY_NOW',
     return_url:`${origin}/api/paypal/return?order=${encodeURIComponent(orderId)}&tenant=${encodeURIComponent(tenantId)}`,
     cancel_url:`${origin}/?payment=cancelled&order=${encodeURIComponent(orderId)}`}}}})});
  const result=await response.json() as {id?:string;links?:Array<{href:string;rel:string}>};
  const url=result.links?.find(l=>l.rel==='payer-action'||l.rel==='approve')?.href;
  if(!response.ok||!result.id||!url)
   return json({error:'PayPal Checkout konnte nicht gestartet werden.'},502,response.status>=500||response.ok?'provider_unavailable':'provider_rejected');
  if(!await saveAttempt(env,attempt.id,result.id,url))return json({error:'Checkout-Zustand konnte nicht gesichert werden.'},503,'db_unavailable');
  return json({url});
 }catch{return json({error:'PayPal Checkout konnte nicht gestartet werden.'},502,'provider_unavailable')}
}

// F-06: the PayPal return is a top-level browser navigation, so every outcome is a 303 to a shop
// page, never a JSON body. The shop reads the order with the guest token and offers the next step.
// declined/error: nothing was captured and the reservation is released, so the customer can approve
// again (PayPal: "handle funding failures"). pending: a capture may exist; the webhook or
// reconciliation settles it and the reservation stays. failed: this order cannot be paid any more.
type PayPalReturnOutcome='success'|'pending'|'declined'|'error'|'failed';
const PAYPAL_RETURN_TARGET:Record<PayPalReturnOutcome,string>={success:'payment=success',pending:'payment=pending',
 declined:'payment=failed&reason=declined',error:'payment=failed&reason=error',failed:'payment=failed'};
// The request log line carries why a return did not succeed (errorClass), like a JSON error would.
function paypalReturnRedirect(url:URL,outcome:PayPalReturnOutcome,errorClass?:string){
 const orderId=url.searchParams.get('order');
 const response=Response.redirect(isUuid(orderId)?`${url.origin}/?${PAYPAL_RETURN_TARGET[outcome]}&order=${encodeURIComponent(orderId)}`:`${url.origin}/`,303);
 if(errorClass)responseErrors.set(response,errorClass);
 return response;
}
// An unclear capture or a provider mismatch needs a human (error); a decline is routine (warn).
function logPayPalReturn(outcome:PayPalReturnOutcome,reason:string,fields:Record<string,unknown>){
 logEvent(outcome==='pending'||reason==='provider_mismatch'?'error':'warn','paypal_return',{provider:'paypal',outcome,reason,...fields});
}
// Issues after which PayPal expects the payer to approve again, e.g. with another funding source.
const PAYPAL_DECLINE_ISSUES=new Set(['INSTRUMENT_DECLINED','PAYER_ACTION_REQUIRED','ORDER_NOT_APPROVED','TRANSACTION_REFUSED',
 'PAYER_CANNOT_PAY','REDIRECT_PAYER_FOR_ALTERNATE_FUNDING','MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED','CARD_EXPIRED',
 'PAYER_ACCOUNT_RESTRICTED','PAYER_ACCOUNT_LOCKED_OR_CLOSED']);
type CaptureVerdict={outcome:PayPalReturnOutcome;reason:string;release:boolean;issue?:string;capture?:PayPalCapture};
// A 4xx means PayPal refused the request and created no capture; one order is never captured twice,
// so releasing after a 4xx cannot double-charge. 409 (same request still running) and
// ORDER_ALREADY_CAPTURED mean a capture may exist, as do 5xx and lost responses.
async function judgePayPalCapture(response:Response):Promise<CaptureVerdict>{
 const body=await response.json().catch(()=>null) as {name?:string;details?:Array<{issue?:string}>;
  purchase_units?:Array<{payments?:{captures?:PayPalCapture[]}}>}|null;
 if(response.status>=400&&response.status<500&&response.status!==409){
  const issue=body?.details?.find(d=>typeof d?.issue==='string')?.issue??body?.name??'';
  if(issue==='ORDER_ALREADY_CAPTURED')return {outcome:'pending',reason:'already_captured',release:false,issue};
  return PAYPAL_DECLINE_ISSUES.has(issue)?{outcome:'declined',reason:issue.toLowerCase(),release:true,issue}
   :{outcome:'error',reason:'capture_rejected',release:true,issue:issue||String(response.status)};
 }
 const capture=body?.purchase_units?.[0]?.payments?.captures?.[0];
 if(!response.ok||!capture?.id)return {outcome:'pending',reason:'capture_unconfirmed',release:false};
 if(capture.status==='COMPLETED')return {outcome:'success',reason:'captured',release:false,capture};
 if(capture.status==='DECLINED'||capture.status==='FAILED')return {outcome:'failed',reason:`capture_${capture.status.toLowerCase()}`,release:false,capture};
 return {outcome:'pending',reason:'capture_pending',release:false,capture};
}
type PayPalReservation={outcome:'reserved'|'paid'|'in_progress'|'failed'|'cancelled'|'unknown';id?:string;account?:string;
 amountCents?:number;currency?:string;sequence?:number};
const RESERVATION_REDIRECT:Record<Exclude<PayPalReservation['outcome'],'reserved'>,PayPalReturnOutcome>=
 {paid:'success',in_progress:'pending',failed:'failed',cancelled:'failed',unknown:'failed'};

async function paypalReturn(req:Request,env:Env){
 if(req.method!=='GET')return json({error:'Method not allowed'},405,'method_not_allowed');
 const url=new URL(req.url),orderId=url.searchParams.get('order'),tenantId=url.searchParams.get('tenant'),reference=url.searchParams.get('token');
 if(!reference||!isUuid(orderId)||!isUuid(tenantId))return paypalReturnRedirect(url,'failed','invalid_input');
 requestTenants.set(req,tenantId);
 // I-6: a partner-mode capture is never sent without the platform's partner attribution; nothing is reserved yet.
 const auth=await paypalAuth(env,tenantId);
 if(auth===undefined)return paypalReturnRedirect(url,'error','db_unavailable');
 if(!auth)return paypalReturnRedirect(url,'error','config_paypal');
 if(!auth.direct&&!env.PAYPAL_PARTNER_ATTRIBUTION_ID)return paypalReturnRedirect(url,'error','config_paypal_partner');
 let r:PayPalReservation|null=null;
 try{
  const reserved=await rpc(env,'reserve_paypal_capture_v2',{p_order_id:orderId,p_tenant_id:tenantId,p_reference:reference});
  if(reserved.ok)r=await reserved.json() as PayPalReservation|null;
  else if(reserved.status===400)r={outcome:'unknown'};
 }catch{}
 if(!r?.outcome)return paypalReturnRedirect(url,'error','db_unavailable');
 if(r.outcome!=='reserved')return paypalReturnRedirect(url,RESERVATION_REDIRECT[r.outcome]??'failed',
  r.outcome==='paid'?undefined:`reservation_${r.outcome}`);
 const a={id:r.id!,account:r.account!,amountCents:r.amountCents!,currency:r.currency!,sequence:r.sequence!};
 const finish=async(outcome:PayPalReturnOutcome,reason:string,release:boolean,extra:Record<string,unknown>={})=>{
  let released:boolean|null=null;
  if(release){
   const res=await rpc(env,'release_paypal_capture_v1',{p_attempt_id:a.id,p_sequence:a.sequence,p_reason:reason}).catch(()=>null);
   released=res?.ok===true&&await res.json().catch(()=>false)===true;
  }
  if(outcome!=='success')logPayPalReturn(outcome,reason,{tenantId,released,...extra});
  return paypalReturnRedirect(url,outcome,outcome==='success'?undefined:reason);
 };
 let token:string,payer:string|undefined;
 try{
  token=await paypalAccessToken(env,auth);
  // Confirm the provider order's account and amount BEFORE capture.
  const check=await fetch(`${paypalBase(env)}/v2/checkout/orders/${encodeURIComponent(reference)}`,{
   headers:{authorization:`Bearer ${token}`,...paypalAuthAssertion(auth,a.account)}});
  const info=await check.json().catch(()=>null) as PayPalOrder|null;
  if(!check.ok||!info)return finish('error','provider_unavailable',true,{status:check.status});
  const unit=info.purchase_units?.[0];
  payer=info.payment_source?.paypal?.account_id??info.payer?.payer_id;
  if(info.purchase_units?.length!==1||!unit||!paypalOrderBound(auth,a.account,unit.payee?.merchant_id,{tenantId,attemptId:a.id,reference})||unit.amount?.currency_code!==a.currency||
   paypalCents(unit.amount?.value)!==a.amountCents)return finish('failed','provider_mismatch',true);
 }catch{return finish('error','provider_unavailable',true)}
 let verdict:CaptureVerdict;
 try{
  // One PayPal-Request-Id per reservation: a retry after a decline must reach PayPal, not its idempotency cache.
  const response=await fetch(`${paypalBase(env)}/v2/checkout/orders/${encodeURIComponent(reference)}/capture`,{
   method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',
    'paypal-request-id':`capture-${a.id}-${a.sequence}`,...paypalPartnerHeaders(env,auth),
    ...paypalAuthAssertion(auth,a.account)},body:'{}'});
  verdict=await judgePayPalCapture(response);
 }catch{verdict={outcome:'pending',reason:'capture_unconfirmed',release:false}}
 const c=verdict.capture;
 if(c&&(c.amount?.currency_code!==a.currency||paypalCents(c.amount?.value)!==a.amountCents))
  return finish('pending','provider_mismatch',false);
 if(c&&(verdict.outcome==='success'||verdict.outcome==='failed')){
  // Same event IDs as reconciliation, so a late return, replay or reconciliation run is deduplicated.
  const status=verdict.outcome==='success'?'paid':'failed';
  const eventId=status==='paid'?`capture:${c.id}`:`capture:${c.id}:${c.status!.toLowerCase()}`;
  const applied=await rpc(env,'apply_checkout_event_v2',{p_provider:'paypal',p_account:a.account,p_event_id:eventId,
   p_reference:reference,p_amount_cents:a.amountCents,p_currency:a.currency,p_new_status:status,p_source:'capture'}).catch(()=>null);
  if(applied?.ok!==true||await applied.json().catch(()=>false)!==true)return finish('pending','capture_not_recorded',false);
  if(status==='paid')await recordPaymentFingerprint(env,'paypal',reference,payer);
 }
 return finish(verdict.outcome,verdict.reason,verdict.release,{errorClass:verdict.issue});
}

// null: lookup failed (retryable); undefined: no attempt owns this reference.
async function paypalReferenceAccount(env:Env,reference:string):Promise<string|null|undefined>{
 try{
  const res=await rpc(env,'paypal_reference_account_v1',{p_reference:reference});
  if(!res.ok)return null;
  const account=await res.json();
  return typeof account==='string'?account:undefined;
 }catch{return null}
}
// null: lookup failed (retryable); undefined: no attempt owns this reference.
async function paypalReferenceTenant(env:Env,reference:string):Promise<{tenantId:string;attemptId:string}|null|undefined>{
 try{
  const res=await rpc(env,'paypal_reference_tenant_v1',{p_reference:reference});
  if(!res.ok)return null;
  const owner=await res.json() as {tenantId?:unknown;attemptId?:unknown}|null;
  return owner&&isUuid(owner.tenantId)&&isUuid(owner.attemptId)?{tenantId:owner.tenantId,attemptId:owner.attemptId}:undefined;
 }catch{return null}
}
async function paypalWebhook(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 const raw=await req.text();let event:any;
 try{event=JSON.parse(raw)}catch{return json({error:'Invalid JSON'},400,'invalid_input')}
 if(!event||typeof event!=='object'||Array.isArray(event))return json({error:'Invalid JSON'},400,'invalid_input');
 // The event's PayPal order picks the verifier: a direct-mode tenant's own app and webhook ID, otherwise the
 // platform app. Nothing is trusted before PayPal verified the event against that webhook ID.
 const named=event.resource?.supplementary_data?.related_ids?.order_id;
 const attempt=typeof named==='string'&&named?await paypalReferenceTenant(env,named):undefined;
 if(attempt===null)return json({error:'Webhook could not be processed'},503,'db_unavailable');
 const tenantId=attempt?.tenantId;
 if(tenantId)requestTenants.set(req,tenantId);
 const auth=tenantId?await paypalAuth(env,tenantId):platformPayPalAuth(env);
 if(auth===undefined)return json({error:'Webhook could not be processed'},503,'db_unavailable');
 if(!auth?.webhookId){
  // Not one of our checkouts and no platform webhook to verify it with: nothing can be applied, so no retries.
  if(!tenantId&&!env.PAYPAL_WEBHOOK_ID)return json({received:true,ignored:'unknown_reference'});
  return json({error:'Webhook configuration missing'},500,'config_missing');
 }
 try{
  const token=await paypalAccessToken(env,auth);
  // F-14: PayPal verifies the event exactly as delivered. The raw body is embedded unchanged, because
  // re-serializing the parsed event can change it (escapes, number formats) and fail every check.
  const fields=JSON.stringify({auth_algo:req.headers.get('paypal-auth-algo'),cert_url:req.headers.get('paypal-cert-url'),
   transmission_id:req.headers.get('paypal-transmission-id'),transmission_sig:req.headers.get('paypal-transmission-sig'),
   transmission_time:req.headers.get('paypal-transmission-time'),webhook_id:auth.webhookId});
  const verification=await fetch(`${paypalBase(env)}/v1/notifications/verify-webhook-signature`,{
   method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
   body:`${fields.slice(0,-1)},"webhook_event":${raw.trim()}}`});
  // A PayPal outage (or our credentials being refused) is not a forged signature: 502 makes PayPal
  // retry and the log says which it was. Other 4xx answers concern the request and stay 400.
  if(verification.status>=500||[401,403,429].includes(verification.status))
   return json({error:'Webhook verification failed'},502,'provider_unavailable');
  const verified=await verification.json().catch(()=>({})) as {verification_status?:string};
  if(verified.verification_status!=='SUCCESS')return json({error:'Invalid signature'},400,'invalid_signature');
  if(!['PAYMENT.CAPTURE.COMPLETED','PAYMENT.CAPTURE.DENIED','PAYMENT.CAPTURE.PENDING'].includes(event.event_type))
   return json({received:true});
  const ref=event.resource?.supplementary_data?.related_ids?.order_id;
  const amount=event.resource?.amount;
  const payee=event.resource?.payee?.merchant_id;
  const cents=paypalCents(amount?.value);
  const orderHint=event.resource?.custom_id;
  const e={eventId:typeof event.id==='string'?event.id:undefined,eventType:event.event_type,account:typeof payee==='string'&&!auth.direct?payee:undefined,
   reference:typeof ref==='string'?ref:undefined,amountCents:Number.isNaN(cents)?undefined:cents,
   currency:typeof amount?.currency_code==='string'?amount.currency_code:undefined,orderHint:typeof orderHint==='string'?orderHint:undefined};
  if(!e.eventId||!e.reference||!e.currency||e.amountCents===undefined||(payee!=null&&!auth.direct&&!e.account))return ignoreWebhook('paypal','incomplete_event',e);
  // F-14: capture events do not always carry resource.payee. The signed event's PayPal order ID is
  // unique, so the account then comes from the attempt that owns it; amount and currency still match.
  // Direct mode always takes it from the attempt, which must belong to the app that verified the event.
  if(!e.account){
   const owner=await paypalReferenceAccount(env,e.reference);
   if(owner===null)return json({error:'Webhook could not be processed'},503);
   if(owner===undefined)return ignoreWebhook('paypal','unknown_reference',e);
   if(auth.direct&&(!attempt||!paypalOrderBound(auth,owner,payee,{tenantId:attempt.tenantId,attemptId:attempt.attemptId,reference:e.reference})))return ignoreWebhook('paypal','account_mismatch',e);
   e.account=owner;
  }
  const status=event.event_type==='PAYMENT.CAPTURE.COMPLETED'?'paid':
   event.event_type==='PAYMENT.CAPTURE.DENIED'?'failed':'pending';
  return applyWebhookEvent(env,'paypal',{...e,eventId:e.eventId,account:e.account,reference:e.reference,amountCents:e.amountCents,currency:e.currency},status);
 }catch{return json({error:'Webhook verification failed'},502,'provider_unavailable')}
}

// DEV-002 AP5: reconcile stuck attempts by reading provider state only. Nothing here creates,
// captures or refunds a payment; `paid` is only set from what the provider reports.
type StaleAttempt={id:string;orderId:string;tenantId:string;provider:'stripe'|'paypal';kind:'reserved'|'stripe_ready'|'paypal_capture';
 amountCents:number;currency:string;providerAccount:string;providerReference:string|null;createdEpoch:number;mayAbandon:boolean};
type StripeSession={id?:string;url?:string|null;status?:string;payment_status?:string;amount_total?:number;currency?:string;metadata?:{order_id?:string;tenant_id?:string}};
type PayPalCapture={id?:string;status?:string;amount?:{value?:string;currency_code?:string}};
type PayPalOrder={id?:string;status?:string;payer?:{payer_id?:string};payment_source?:{paypal?:{account_id?:string}};purchase_units?:Array<{payee?:{merchant_id?:string};amount?:{currency_code?:string;value?:string};payments?:{captures?:PayPalCapture[]}}>};
type Resolution=['note'|'abandon'|'release_capture',string];
const RECONCILE={limit:20,reservedGraceSeconds:120,abandonAfterSeconds:1800,staleSeconds:600,timeoutMs:10000,stripePages:5};

function paypalCents(value:string|undefined){return /^\d+\.\d{2}$/.test(value??'')?Math.round(Number(value)*100):NaN}
async function applyVerified(env:Env,a:StaleAttempt,eventId:string,reference:string,status:'paid'|'failed'):Promise<Resolution>{
 const res=await rpc(env,'apply_checkout_event_v2',{p_provider:a.provider,p_account:a.providerAccount,p_event_id:eventId,
  p_reference:reference,p_amount_cents:a.amountCents,p_currency:a.currency,p_new_status:status,p_source:'reconciliation'});
 return ['note',res.ok&&await res.json()===true?`provider_${status}`:'event_rejected'];
}
async function stripeGet(env:Env,account:string,path:string){
 const response=await fetch(`https://api.stripe.com/v1/${path}`,{headers:{authorization:`Bearer ${env.STRIPE_SECRET_KEY}`,'stripe-account':account},
  signal:AbortSignal.timeout(RECONCILE.timeoutMs)});
 return {response,body:await response.json().catch(()=>null)};
}
function stripeSessionMatches(s:StripeSession,a:StaleAttempt){
 return typeof s.id==='string'&&s.id.startsWith('cs_')&&s.metadata?.order_id===a.orderId&&s.metadata?.tenant_id===a.tenantId&&
  s.amount_total===a.amountCents&&s.currency?.toUpperCase()===a.currency;
}
async function settleStripeSession(env:Env,a:StaleAttempt,s:StripeSession):Promise<Resolution>{
 if(s.status==='complete'&&s.payment_status==='paid')return applyVerified(env,a,`reconcile:${s.id}:paid`,s.id!,'paid');
 if(s.status==='expired')return applyVerified(env,a,`reconcile:${s.id}:expired`,s.id!,'failed');
 return ['note',s.status==='open'?'provider_open':'provider_pending'];
}
// The start response was lost: look for the session carrying this order's metadata.
async function reconcileStripeReserved(env:Env,a:StaleAttempt):Promise<Resolution>{
 const matches:StripeSession[]=[];let after='',complete=false;
 for(let page=0;page<RECONCILE.stripePages&&!complete;page++){
  const query=new URLSearchParams({limit:'100','created[gte]':String(a.createdEpoch-300),'created[lte]':String(a.createdEpoch+900)});
  if(after)query.set('starting_after',after);
  const {response,body}=await stripeGet(env,a.providerAccount,`checkout/sessions?${query}`);
  if(!response.ok||!Array.isArray(body?.data))return ['note','provider_unavailable'];
  const data=body.data as StripeSession[];
  matches.push(...data.filter(s=>s.metadata?.order_id===a.orderId));
  complete=body.has_more!==true||!data.length;after=data[data.length-1]?.id??'';
 }
 if(matches.length>1)return ['note','provider_ambiguous'];
 if(!matches.length){
  if(!complete)return ['note','provider_inconclusive'];
  return a.mayAbandon?['abandon','abandoned_no_stripe_session']:['note','provider_session_missing'];
 }
 const s=matches[0];
 if(!stripeSessionMatches(s,a))return ['note','provider_mismatch'];
 const adopted=await rpc(env,'adopt_checkout_reference_v1',{p_attempt_id:a.id,p_reference:s.id,p_url:s.status==='open'?s.url??null:null});
 if(!adopted.ok||await adopted.json()!==true)return ['note','adopt_rejected'];
 return settleStripeSession(env,a,s);
}
// Session exists but no webhook settled it.
async function reconcileStripeReady(env:Env,a:StaleAttempt):Promise<Resolution>{
 const {response,body}=await stripeGet(env,a.providerAccount,`checkout/sessions/${encodeURIComponent(a.providerReference??'')}`);
 if(response.status===404)return ['note','provider_not_found'];
 if(!response.ok||!body)return ['note','provider_unavailable'];
 const s=body as StripeSession;
 if(s.id!==a.providerReference||!stripeSessionMatches(s,a))return ['note','provider_mismatch'];
 return settleStripeSession(env,a,s);
}
// Capture was reserved but its result never arrived. Read the order; never capture again here.
async function reconcilePayPalCapture(env:Env,a:StaleAttempt):Promise<Resolution>{
 const signal=AbortSignal.timeout(RECONCILE.timeoutMs);
 const auth=await paypalAuth(env,a.tenantId);
 if(!auth)return ['note',auth===null?'paypal_config_missing':'provider_unavailable'];
 const token=await paypalAccessToken(env,auth,signal);
 const response=await fetch(`${paypalBase(env)}/v2/checkout/orders/${encodeURIComponent(a.providerReference??'')}`,{
  headers:{authorization:`Bearer ${token}`,...paypalAuthAssertion(auth,a.providerAccount)},signal});
 if(response.status===404)return ['note','provider_not_found'];
 const order=await response.json().catch(()=>null) as PayPalOrder|null;
 if(!response.ok||!order)return ['note','provider_unavailable'];
 const unit=order.purchase_units?.[0];
 if(order.id!==a.providerReference||order.purchase_units?.length!==1||!unit||!paypalOrderBound(auth,a.providerAccount,unit.payee?.merchant_id,{tenantId:a.tenantId,attemptId:a.id,reference:order.id})||
  unit.amount?.currency_code!==a.currency||paypalCents(unit.amount?.value)!==a.amountCents)return ['note','provider_mismatch'];
 const captures=unit.payments?.captures??[],reference=order.id;
 const completed=captures.find(c=>c.status==='COMPLETED');
 if(completed){
  if(!completed.id||completed.amount?.currency_code!==a.currency||paypalCents(completed.amount?.value)!==a.amountCents)
   return ['note','provider_mismatch'];
  // Same event ID as the return path, so a late return or replay is deduplicated.
  return applyVerified(env,a,`capture:${completed.id}`,reference,'paid');
 }
 if(captures.some(c=>c.status==='PENDING'))return ['note','provider_pending'];
 const declined=captures.find(c=>c.status==='DECLINED'||c.status==='FAILED');
 if(declined?.id)return applyVerified(env,a,`capture:${declined.id}:${declined.status!.toLowerCase()}`,reference,'failed');
 if(captures.length)return ['note','provider_unhandled'];
 if(order.status==='VOIDED')return applyVerified(env,a,`reconcile:${reference}:voided`,reference,'failed');
 if(['CREATED','SAVED','APPROVED','PAYER_ACTION_REQUIRED'].includes(order.status??''))return ['release_capture','capture_not_found'];
 return ['note','provider_unhandled'];
}
async function reconcileAttempt(env:Env,a:StaleAttempt):Promise<Resolution>{
 if(a.kind==='reserved'){
  if(a.provider==='stripe')return reconcileStripeReserved(env,a);
  // PayPal has no order search and nothing can be captured without a stored reference.
  return a.mayAbandon?['abandon','abandoned_no_paypal_reference']:['note','awaiting_abandon_window'];
 }
 if(!a.providerReference)return ['note','missing_reference'];
 return a.provider==='stripe'?reconcileStripeReady(env,a):reconcilePayPalCapture(env,a);
}
async function reconcileCheckoutAttempts(env:Env){
 const claimed=await rpc(env,'claim_checkout_reconciliation_v1',{p_limit:RECONCILE.limit,
  p_reserved_grace_seconds:RECONCILE.reservedGraceSeconds,p_abandon_after_seconds:RECONCILE.abandonAfterSeconds,
  p_stale_seconds:RECONCILE.staleSeconds}).catch(()=>null);
 const attempts=claimed?.ok?await claimed.json().catch(()=>null) as StaleAttempt[]|null:null;
 if(!Array.isArray(attempts)){logEvent('error','cron_job',{job:'reconciliation',outcome:'error',errorClass:'db_unavailable'});return []}
 const results:Array<{id:string;outcome:string}>=[];
 const counts:Record<string,number>={};
 for(const attempt of attempts){
  let [action,outcome]:Resolution=['note','provider_unavailable'];
  try{[action,outcome]=await reconcileAttempt(env,attempt)}catch{counts.exception=(counts.exception??0)+1}
  const resolved=await rpc(env,'resolve_checkout_reconciliation_v1',{p_attempt_id:attempt.id,p_action:action,p_outcome:outcome}).catch(()=>null);
  const accepted=resolved?.ok===true&&await resolved.json().catch(()=>false)===true;
  if(!accepted&&action!=='note'){
   outcome=`${action}_rejected`;
   await rpc(env,'resolve_checkout_reconciliation_v1',{p_attempt_id:attempt.id,p_action:'note',p_outcome:outcome}).catch(()=>null);
  }
  counts[outcome]=(counts[outcome]??0)+1;
  results.push({id:attempt.id,outcome});
 }
 const needsReview=results.some(r=>/(mismatch|ambiguous|unhandled|not_found|rejected|missing_reference)$/.test(r.outcome));
 logEvent(needsReview||counts.exception?'warn':'info','cron_job',{job:'reconciliation',outcome:'ok',counts:{attempts:attempts.length,...counts}});
 return results;
}

// Abuse protection: cancel new, unpaid Stripe/PayPal orders whose checkout ended hours ago (abandoned or fake), so
// they do not pile up in the order list. The database decides which orders are due (expire_unpaid_online_orders_v1).
const ORDER_EXPIRY={limit:200};
async function expireUnpaidOrders(env:Env){
 const res=await rpc(env,'expire_unpaid_online_orders_v1',{p_limit:ORDER_EXPIRY.limit}).catch(()=>null);
 const result=res?.ok?await res.json().catch(()=>null) as {expired?:unknown}|null:null;
 if(!result||!Number.isInteger(result.expired)){logEvent('error','cron_job',{job:'order_expiry',outcome:'error',errorClass:'db_unavailable'});return null}
 logEvent('info','cron_job',{job:'order_expiry',outcome:'ok',counts:{expired:result.expired as number}});
 return result.expired as number;
}

// Phone verification: remove expired SMS codes with their numbers (purge_phone_verification_codes_v1) on every run,
// so a code nobody entered is gone a few minutes after its 10 minutes; logs the count only.
// Newsletter: addresses that never confirmed (30 days after their link expired) and old read-log entries.
async function purgeNewsletter(env:Env){
 const res=await rpc(env,'purge_newsletter_v1',{}).catch(()=>null);
 const result=res?.ok?await res.json().catch(()=>null) as {subscribers?:unknown;accessEvents?:unknown}|null:null;
 if(!result||!Number.isInteger(result.subscribers)||!Number.isInteger(result.accessEvents)){logEvent('error','cron_job',{job:'newsletter_purge',outcome:'error',errorClass:'db_unavailable'});return null}
 logEvent('info','cron_job',{job:'newsletter_purge',outcome:'ok',counts:{subscribers:result.subscribers as number,accessEvents:result.accessEvents as number}});
 return result;
}

// Student registration (docs/SCHUELERANGEBOT.md): student marks the day after they run out, raffle entries left after
// 31.01.2027.
async function purgeStudentData(env:Env){
 const res=await rpc(env,'purge_student_data_v1',{}).catch(()=>null);
 const result=res?.ok?await res.json().catch(()=>null) as Record<string,unknown>|null:null;
 if(!result||!Number.isInteger(result.statuses)||!Number.isInteger(result.raffleEntries)){logEvent('error','cron_job',{job:'student_purge',outcome:'error',errorClass:'db_unavailable'});return null}
 logEvent('info','cron_job',{job:'student_purge',outcome:'ok',counts:{statuses:result.statuses as number,raffleEntries:result.raffleEntries as number}});
 return result;
}

async function purgePhoneCodes(env:Env){
 const res=await rpc(env,'purge_phone_verification_codes_v1',{}).catch(()=>null);
 const result=res?.ok?await res.json().catch(()=>null) as {deleted?:unknown}|null:null;
 if(!result||!Number.isInteger(result.deleted)){logEvent('error','cron_job',{job:'phone_code_purge',outcome:'error',errorClass:'db_unavailable'});return null}
 logEvent('info','cron_job',{job:'phone_code_purge',outcome:'ok',counts:{deleted:result.deleted as number}});
 return result.deleted as number;
}

// Werbe-Tracking (docs/WERBE_TRACKING.md): a consent log goes 3 years after its last decision; the match data of a
// server purchase event (click IDs, IP address, user agent) after 7 days at the latest.
async function purgeTrackingConsent(env:Env){
 const res=await rpc(env,'purge_tracking_consent_v1',{}).catch(()=>null);
 const result=res?.ok?await res.json().catch(()=>null) as {events?:unknown;matches?:unknown}|null:null;
 if(!result||!Number.isInteger(result.events)){logEvent('error','cron_job',{job:'tracking_consent_purge',outcome:'error',errorClass:'db_unavailable'});return null}
 logEvent('info','cron_job',{job:'tracking_consent_purge',outcome:'ok',counts:{events:result.events as number,...(Number.isInteger(result.matches)?{matches:result.matches as number}:{})}});
 return result;
}

// D1: re-dispatch order e-mails whose first delivery failed or never happened. The database
// decides which rows are due (backoff, max attempts, lease); the order-notifications function
// claims each row by its dispatch token, so a duplicate dispatch is a no-op.
const NOTIFICATION_RETRY={limit:25,timeoutMs:10000};
async function retryOrderNotifications(env:Env){
 const claimed=await rpc(env,'claim_due_order_notifications_v1',{p_limit:NOTIFICATION_RETRY.limit}).catch(()=>null);
 const due=claimed?.ok?await claimed.json().catch(()=>null) as Array<{id:string;dispatchToken:string}>|null:null;
 if(!Array.isArray(due)){logEvent('error','cron_job',{job:'notification_retry',outcome:'error',errorClass:'db_unavailable'});return []}
 const base=env.SUPABASE_URL.replace(/\/+$/,'');
 const results:Array<{id:string;status:number}>=[];
 for(const row of due){
  const response=await fetch(`${base}/functions/v1/order-notifications`,{method:'POST',
   headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,'content-type':'application/json'},
   body:JSON.stringify({outbox_id:row.id,dispatch_token:row.dispatchToken}),signal:AbortSignal.timeout(NOTIFICATION_RETRY.timeoutMs)}).catch(()=>null);
  results.push({id:row.id,status:response?.status??0});
 }
 const counts={due:due.length,sent:results.filter(r=>r.status>=200&&r.status<300).length,
  failed:results.filter(r=>r.status>=300).length,unreachable:results.filter(r=>r.status===0).length};
 logEvent(counts.failed||counts.unreachable?'warn':'info','cron_job',{job:'notification_retry',outcome:'ok',counts});
 return results;
}

// DEV-017: alert cron. The database computes the health snapshot and keeps settings and dedupe state
// (begin_/finish_ops_alert_run_v1); this code decides which signals are due and mails one short summary per
// audience through Resend: the platform recipients get every tenant in German, a tenant with its own alert e-mail
// gets its own signals in the language of that address (message_locale_for_v1, owner message catalog,
// docs/NACHRICHTEN_SPRACHE.md). Counts and tenant names only, never order or customer data.
// A signal is mailed when it is new or its count rose; unchanged ones are repeated after repeatMinutes,
// doubling up to maxRepeatMinutes. A signal that cleared is forgotten, so a new occurrence alerts at once.
// A mail to a tenant's own address that Resend rejects does not degrade platform health: it is counted as tenantMailFailed,
// retried on the same doubling schedule and shown to the tenant in admin until a mail is delivered.
type Thresholds=Record<string,number>;
type AlertTenant={tenantId:string;name:string;timezone:string|null;alertEmail:string|null;alertFailedCount:number;alertFailedAt:string|null;
 health:Record<string,number>};
type AlertStateRow={key:string;lastValue:number;firstSeenAt:string;lastSentAt:string|null;sentCount:number};
type AlertRun={runId:string;testRequested:boolean;settings:{recipients:string[];sender:string|null;timezone:string;thresholds:Thresholds};
 jobs:{notificationSweeperLastRunAt:string|null};tenants:AlertTenant[];state:AlertStateRow[]};
// label: the German line of the platform mail; message: the same signal from the catalog for the tenant mail.
type AlertItem={key:string;audience:string;scope:string;label:string;message?:MessageRef;value:number;counted:boolean};
const OPS_ALERTS={leaseSeconds:240,timeoutMs:10000};
const ALERT_SIGNALS:Array<{signal:string;count:string;label:(t:Thresholds)=>string;message:(t:Thresholds)=>MessageRef;flag?:'RECONCILIATION_ENABLED'}>=[
 {signal:'checkoutStuck',count:'checkoutStuckCount',label:t=>`Online-Zahlungen ohne Abschluss seit über ${t.checkoutStuckMinutes} Min.`,
  message:t=>({key:'alert.signal.checkout_stuck',vars:{minutes:t.checkoutStuckMinutes}})},
 {signal:'checkoutNeedsReview',count:'checkoutNeedsReviewCount',label:()=>'Zahlungen, die der Abgleich nicht klären konnte (bitte prüfen)',
  message:()=>'alert.signal.checkout_needs_review'},
 {signal:'paymentAlertsOpen',count:'paymentAlertsOpenCount',label:()=>'Verspätete Zahlungen oder Zahlungen für stornierte Bestellungen ohne Entscheidung',
  message:()=>'alert.signal.payment_alerts_open'},
 {signal:'outboxFailed',count:'outboxFailedCount',label:()=>'Bestell-E-Mails endgültig fehlgeschlagen (letzte 24 Std.)',message:()=>'alert.signal.outbox_failed'},
 {signal:'outboxStuck',count:'outboxStuckCount',label:t=>`Bestell-E-Mails seit über ${t.outboxStuckMinutes} Min. nicht zugestellt`,
  message:t=>({key:'alert.signal.outbox_stuck',vars:{minutes:t.outboxStuckMinutes}})},
 {signal:'ordersUnacknowledged',count:'ordersUnacknowledgedCount',label:t=>`Bestellungen seit über ${t.ordersUnacknowledgedMinutes} Min. nicht angenommen`,
  message:t=>({key:'alert.signal.orders_unacknowledged',vars:{minutes:t.ordersUnacknowledgedMinutes}})},
 {signal:'reconciliationOverdue',count:'reconciliationOverdueCount',label:t=>`Zahlungsabgleich seit über ${t.reconciliationOverdueMinutes} Min. überfällig`,
  message:t=>({key:'alert.signal.reconciliation_overdue',vars:{minutes:t.reconciliationOverdueMinutes}}),flag:'RECONCILIATION_ENABLED'},
];

function activeAlerts(run:AlertRun,env:Env,now:number){
 const t=run.settings.thresholds,items:AlertItem[]=[];
 for(const tenant of run.tenants)for(const s of ALERT_SIGNALS){
  const value=Number(tenant.health?.[s.signal]??0),min=Number(t[s.count]??1);
  if((s.flag&&env[s.flag]!=='true')||!(min>=1)||!(value>=min))continue;
  const item={scope:tenant.name,label:s.label(t),message:s.message(t),value,counted:true};
  items.push({...item,key:`p:${tenant.tenantId}:${s.signal.toLowerCase()}`,audience:'platform'});
  if(tenant.alertEmail)items.push({...item,key:`t:${tenant.tenantId}:${s.signal.toLowerCase()}`,audience:`tenant:${tenant.tenantId}`});
 }
 // The sweeper writes its own heartbeat; when it is switched on but silent, failed mails are not retried.
 if(env.NOTIFICATION_RETRY_ENABLED==='true'&&!(now-Date.parse(run.jobs?.notificationSweeperLastRunAt??'')<t.jobStaleMinutes*60000))
  items.push({key:'p:platform:notificationsweeperstale',audience:'platform',scope:'Plattform',counted:false,
   label:`Automatischer E-Mail-Versand ohne Lauf seit über ${t.jobStaleMinutes} Min.`,value:1});
 return items;
}
const repeatDelay=(t:Thresholds,count:number)=>Math.min(t.repeatMinutes*2**Math.max(count-1,0),t.maxRepeatMinutes)*60000;
function alertDue(item:AlertItem,state:AlertStateRow|undefined,t:Thresholds,now:number){
 if(!state?.lastSentAt||item.value>state.lastValue)return true;
 return now-Date.parse(state.lastSentAt)>=repeatDelay(t,state.sentCount);
}
function alertTime(now:number,timezone:string|null|undefined){
 const format=(timeZone:string)=>new Intl.DateTimeFormat('de-DE',{dateStyle:'medium',timeStyle:'short',timeZone}).format(new Date(now));
 try{return `${format(timezone||'UTC')} Uhr`}catch{return `${format('UTC')} Uhr (UTC)`}
}
type AlertMail={subject:string;text:string;html?:string};
const alertStatus=(item:AlertItem,previous:Map<string,AlertStateRow>)=>{
 const p=previous.get(item.key);
 return !p?.lastSentAt?'new':item.value>p.lastValue?'rose':'unchanged';
};
const ALERT_STATUS_DE={new:'neu',rose:'gestiegen',unchanged:'weiterhin'};
// The platform mail: German, every tenant, with hints for the operator.
function platformAlertMail(items:AlertItem[],previous:Map<string,AlertStateRow>,t:Thresholds,now:number,timezone:string|null):AlertMail{
 const n=items.length,points=`${n} ${n===1?'offener Punkt':'offene Punkte'}`;
 const lines=items.map(i=>`• ${i.scope}: ${i.label}${i.counted?`: ${i.value}`:''} (${ALERT_STATUS_DE[alertStatus(i,previous)]})`);
 return {subject:`Plattform-Alarm: ${points}`,
  text:`Hallo,\n\ndie Überwachung meldet am ${alertTime(now,timezone)}:\n\n${lines.join('\n')}\n\n`+
   'Übersicht im SQL-Editor: select public.ops_platform_health_v1();\nAnleitung: docs/BETRIEB_MONITORING.md, Abschnitt „Alarme bearbeiten“.\n\n'+
   `Neue oder gestiegene Punkte werden sofort gemeldet, unveränderte frühestens nach ${t.repeatMinutes} Min. erneut.\n`};
}
const validTimeZone=(timeZone:string)=>{try{new Intl.DateTimeFormat('en',{timeZone});return true}catch{return false}};
// The mail to a tenant's own alert address in the language of that address, with an HTML part. The time is in the
// tenant's time zone; UTC (and said so) when that zone is unknown.
function tenantAlertMail(items:AlertItem[],previous:Map<string,AlertStateRow>,t:Thresholds,now:number,timezone:string|null,tenantName:string,locale:string):AlertMail{
 const zone=timezone||'UTC';
 const time:MessageRef=validTimeZone(zone)?{key:'alert.time',vars:{time:{at:now,timeZone:zone}}}:{key:'alert.time_utc',vars:{time:{at:now,timeZone:'UTC'}}};
 const lines:MessageRef[]=items.map(i=>({key:'alert.line',vars:{label:i.message!,count:i.value,status:`alert.status.${alertStatus(i,previous)}`}}));
 const m=renderMessage('alert',locale,{business:tenantName,count:items.length,time,lines,repeatMinutes:t.repeatMinutes});
 return {subject:m.subject,text:m.text,html:mailHtml(m)};
}
// The language of a tenant's alert address; German when it cannot be resolved, so the alarm still goes out.
async function alertLocale(env:Env,tenant:AlertTenant):Promise<string>{
 const res=await rpc(env,'message_locale_for_v1',{p_tenant_id:tenant.tenantId,p_email:tenant.alertEmail},AbortSignal.timeout(OPS_ALERTS.timeoutMs)).catch(()=>null);
 const locale=res?.ok?await res.json().catch(()=>null):null;
 if(typeof locale==='string'&&locale)return locale;
 logEvent('warn','message_locale_unavailable',{tenantId:tenant.tenantId,reason:res?`status_${res.status}`:'unreachable'});
 return 'de';
}
async function sendAlertMail(env:Env,from:string|null,to:string[],mail:AlertMail,idempotencyKey:string){
 if(!env.RESEND_API_KEY||!from)return 'not_configured';
 const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{authorization:`Bearer ${env.RESEND_API_KEY}`,
  'content-type':'application/json','idempotency-key':idempotencyKey},body:JSON.stringify({from,to,subject:mail.subject,text:mail.text,html:mail.html}),
  signal:AbortSignal.timeout(OPS_ALERTS.timeoutMs)}).catch(()=>null);
 if(response?.ok)return 'sent';
 if(!response)return 'resend_unreachable';
 // Only a validation error about the `to` field is the recipient's fault; key, sender, domain, testing mode,
 // request and unknown errors are the platform's. The body is read for its name and message only, never logged.
 const error=await response.json().catch(()=>null) as {name?:unknown;message?:unknown}|null;
 if((response.status===400||response.status===422)&&(error?.name==='validation_error'||error?.name==='invalid_parameter')&&
  typeof error.message==='string'&&/`to`|\bto field\b/i.test(error.message))return 'recipient_rejected';
 return `resend_${response.status}`;
}
async function runOpsAlerts(env:Env){
 const began=await rpc(env,'begin_ops_alert_run_v1',{p_lease_seconds:OPS_ALERTS.leaseSeconds}).catch(()=>null);
 const run=began?.ok?await began.json().catch(()=>undefined) as AlertRun|null|undefined:undefined;
 if(run===null){logEvent('info','cron_job',{job:'ops_alerts',outcome:'skipped',reason:'lease_held'});return null}
 if(!run?.runId||!Array.isArray(run.tenants)||!Array.isArray(run.state)||!run.settings?.thresholds){
  logEvent('error','cron_job',{job:'ops_alerts',outcome:'error',errorClass:'db_unavailable'});return null;
 }
 const now=Date.now(),t=run.settings.thresholds,recipients=run.settings.recipients??[];
 const items=activeAlerts(run,env,now),previous=new Map(run.state.map(s=>[s.key,s]));
 const audiences=new Map<string,AlertItem[]>();
 for(const item of items)audiences.set(item.audience,[...audiences.get(item.audience)??[],item]);
 const counts={active:items.length,due:0,mailsSent:0,mailFailed:0,tenantMailFailed:0,tenantMailDeferred:0,unaddressed:0,
  resolved:run.state.filter(s=>!items.some(i=>i.key===s.key)).length};
 const sent=new Set<string>(),delivery:Array<{tenantId:string;alertEmail:string;delivered:boolean}>=[];let failure:string|undefined;
 for(const [audience,group] of audiences){
  const due=group.filter(i=>alertDue(i,previous.get(i.key),t,now)).length;
  if(!due)continue;
  const tenant=run.tenants.find(x=>`tenant:${x.tenantId}`===audience);
  if(tenant?.alertFailedAt&&now-Date.parse(tenant.alertFailedAt)<repeatDelay(t,tenant.alertFailedCount)){counts.tenantMailDeferred++;continue}
  counts.due+=due;
  const to=tenant?.alertEmail?[tenant.alertEmail]:audience==='platform'?recipients:[];
  if(!to.length){counts.unaddressed++;continue}
  let mail:AlertMail|null;
  try{
   mail=tenant?tenantAlertMail(group,previous,t,now,tenant.timezone,tenant.name,await alertLocale(env,tenant))
    :platformAlertMail(group,previous,t,now,run.settings.timezone);
  }catch{mail=null}
  const result=mail?await sendAlertMail(env,run.settings.sender,to,mail,`ops-alert/${run.runId}/${audience}`):'message_render_failed';
  const rejected=Boolean(tenant)&&result==='recipient_rejected';
  if(result==='sent'){counts.mailsSent++;for(const i of group)sent.add(i.key)}
  else if(rejected){counts.tenantMailFailed++;logEvent('warn','cron_job',{job:'ops_alerts',outcome:'tenant_mail_failed',tenantId:tenant!.tenantId,reason:result})}
  else{counts.mailFailed++;failure=result}
  if(tenant?.alertEmail&&(result==='sent'||rejected))delivery.push({tenantId:tenant.tenantId,alertEmail:tenant.alertEmail,delivered:result==='sent'});
 }
 let testSent=false;
 if(run.testRequested&&recipients.length){
  const result=await sendAlertMail(env,run.settings.sender,recipients,{subject:'Plattform-Alarm: Testalarm',
   text:`Hallo,\n\ndas ist ein Testalarm der Überwachung vom ${alertTime(now,run.settings.timezone)}. Wenn du diese E-Mail liest, kommen Alarme an.\n\n`+
    `Aktuell ${items.length===1?'ist 1 Punkt':`sind ${items.length} Punkte`} offen.\n`},`ops-alert/${run.runId}/test`);
  testSent=result==='sent';
  if(testSent)counts.mailsSent++;else{counts.mailFailed++;failure=result}
 }
 const iso=new Date(now).toISOString();
 const state=items.map(i=>{
  const p=previous.get(i.key);
  if(sent.has(i.key))return {key:i.key,lastValue:i.value,firstSeenAt:p?.firstSeenAt??iso,lastSentAt:iso,sentCount:(p?.sentCount??0)+1};
  return p??{key:i.key,lastValue:i.value,firstSeenAt:iso,lastSentAt:null,sentCount:0};
 });
 const finished=await rpc(env,'finish_ops_alert_run_v1',{p_run_id:run.runId,p_state:state,p_summary:counts,p_test_sent:testSent,p_tenant_delivery:delivery}).catch(()=>null);
 const stored=finished?.ok===true&&await finished.json().catch(()=>false)===true;
 logEvent(!stored||counts.mailFailed||counts.unaddressed?'error':counts.tenantMailFailed?'warn':'info','cron_job',{job:'ops_alerts',outcome:stored?'ok':'error',
  errorClass:stored?(failure?'mail_failed':counts.unaddressed?'no_recipients':undefined):'db_unavailable',reason:failure,counts});
 return {items,counts,state};
}

// DEV-017: uptime target. Public answer is {status} only (200 ok / 503 degraded). With the header
// x-health-token matching the HEALTH_TOKEN secret it also says which configuration is present (never a
// value) and when the cron jobs last ran. No provider calls; one database call with a short timeout.
// Degraded: Supabase configuration missing, database unreachable, or a switched-on job is silent
// (the alert cron must be running and able to mail, so a dead watcher is caught from outside).
type OpsStatus={jobStaleMinutes?:number;alertRecipientsConfigured?:boolean;opsAlertsLastRunAt?:string|null;opsAlertsMailFailed?:number;
 notificationSweeperLastRunAt?:string|null;lastReconciledAt?:string|null};
const HEALTH_TIMEOUT_MS=2000;
async function healthDetailAllowed(req:Request,env:Env){
 const given=req.headers.get('x-health-token');
 if(!given||!env.HEALTH_TOKEN||env.HEALTH_TOKEN.length<24)return false;
 const digest=async(value:string)=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
 const [a,b]=await Promise.all([digest(given),digest(env.HEALTH_TOKEN)]);
 let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];
 return diff===0;
}
async function health(req:Request,env:Env){
 if(req.method!=='GET'&&req.method!=='HEAD')return json({error:'Method not allowed'},405,'method_not_allowed');
 const supabaseConfig=Boolean(env.SUPABASE_URL&&env.SUPABASE_SERVICE_ROLE_KEY);
 let ops:OpsStatus|null=null;
 if(supabaseConfig){
  try{const res=await rpc(env,'ops_status_v1',{},AbortSignal.timeout(HEALTH_TIMEOUT_MS));if(res.ok)ops=await res.json() as OpsStatus}catch{}
 }
 const now=Date.now(),fresh=(at:string|null|undefined)=>now-Date.parse(at??'')<(ops?.jobStaleMinutes??20)*60000;
 const alertsOn=env.OPS_ALERTS_ENABLED==='true',retryOn=env.NOTIFICATION_RETRY_ENABLED==='true';
 const jobs={
  opsAlerts:{enabled:alertsOn,lastRunAt:ops?.opsAlertsLastRunAt??null,recipientsConfigured:ops?.alertRecipientsConfigured===true,
   ok:!alertsOn||(fresh(ops?.opsAlertsLastRunAt)&&ops?.opsAlertsMailFailed===0&&ops?.alertRecipientsConfigured===true&&Boolean(env.RESEND_API_KEY))},
  notificationRetry:{enabled:retryOn,lastRunAt:ops?.notificationSweeperLastRunAt??null,ok:!retryOn||fresh(ops?.notificationSweeperLastRunAt)},
  reconciliation:{enabled:env.RECONCILIATION_ENABLED==='true',lastReconciledAt:ops?.lastReconciledAt??null},
 };
 const problem=!supabaseConfig?'config_missing':!ops?'db_unavailable':!jobs.opsAlerts.ok||!jobs.notificationRetry.ok?'job_stale':undefined;
 const body:Record<string,unknown>={status:problem?'degraded':'ok'};
 if(await healthDetailAllowed(req,env))Object.assign(body,{jobs,checks:{supabaseConfig,database:ops!==null,
  paymentConfig:!paymentConfigError(env),paymentMode:env.PAYMENT_MODE==='live'?'live':env.PAYMENT_MODE==='test'?'test':'invalid',
  stripe:Boolean(env.STRIPE_SECRET_KEY),stripeWebhook:Boolean(env.STRIPE_WEBHOOK_SECRET),
  paypal:Boolean(env.PAYPAL_CLIENT_ID&&env.PAYPAL_CLIENT_SECRET&&env.PAYPAL_PARTNER_ATTRIBUTION_ID),paypalWebhook:Boolean(env.PAYPAL_WEBHOOK_ID),
  resend:Boolean(env.RESEND_API_KEY),addressLookup:addressLookupEnabled(env),phoneVerification:phoneVerificationEnabled(env)}});
 const response=json(body,problem?503:200,problem);
 response.headers.set('cache-control','no-store');
 return response;
}

// Address autocomplete in the checkout (docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md). The shop loads nothing from Google
// (docs/LEGAL_TEXTS.md, cookie decision): this Worker asks Places API (New) on the shop's behalf, so Google sees
// Cloudflare's address, never the visitor's, and gets no browser header. Switched on by the GOOGLE_MAPS_API_KEY secret;
// without it every route answers {enabled:false} without any other call and the shop keeps its plain address fields.
// Each lookup counts against address_lookup per client address. What the customer types is never logged.
const PLACES_API='https://places.googleapis.com/v1';
const PLACES_TIMEOUT_MS=5000;
const ADDRESS_INPUT_MIN=3,ADDRESS_INPUT_MAX=120;
// Google: a URL- and filename-safe base64 string of at most 36 characters (the shop sends a UUID).
const PLACES_SESSION=/^[A-Za-z0-9_-]{16,36}$/;
const PLACE_ID=/^[A-Za-z0-9_-]{10,512}$/;
// Suggestions near the restaurant come first (a bias, not a limit); the delivery zones stay the authority.
const ADDRESS_BIAS_RADIUS_M=30000;
const ADDRESS_UNAVAILABLE='Die Adresssuche ist gerade nicht verfügbar. Bitte gib die Adresse von Hand ein.';
const addressLookupEnabled=(env:Env)=>Boolean(env.GOOGLE_MAPS_API_KEY);
function addressJson(body:Record<string,unknown>,status=200,errorClass?:string){
 const response=json({enabled:true,...body},status,errorClass);
 response.headers.set('cache-control','no-store');
 return response;
}

type LatLng={latitude:number;longitude:number};
// Where the restaurant is, from its address, for the bias. One Text Search per address and isolate (and per
// Cloudflare location through the cache), so typing customers do not pay for it again and again.
const addressBiasMemory=new Map<string,{center:LatLng|null;until:number}>();
const ADDRESS_BIAS_HIT_SECONDS=30*86400,ADDRESS_BIAS_MISS_SECONDS=3600;
async function addressBiasCenter(env:Env,address:string):Promise<LatLng|null>{
 const now=Date.now(),known=addressBiasMemory.get(address);
 if(known&&known.until>now)return known.center;
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(address))),b=>b.toString(16).padStart(2,'0')).join('');
 const cache=(globalThis as {caches?:{default?:{match(key:string):Promise<Response|undefined>;put(key:string,res:Response):Promise<void>}}}).caches?.default;
 const cacheKey=`https://address-bias.internal/${digest}`;
 const remember=(center:LatLng|null,seconds:number)=>{addressBiasMemory.set(address,{center,until:now+seconds*1000});return center};
 try{
  const cached=await cache?.match(cacheKey);
  if(cached){const center=await cached.json() as LatLng|null;return remember(center,center?ADDRESS_BIAS_HIT_SECONDS:ADDRESS_BIAS_MISS_SECONDS)}
 }catch{}
 let center:LatLng|null=null;
 try{
  const res=await fetch(`${PLACES_API}/places:searchText`,{method:'POST',signal:AbortSignal.timeout(PLACES_TIMEOUT_MS),
   headers:{'content-type':'application/json','x-goog-api-key':env.GOOGLE_MAPS_API_KEY!,'x-goog-fieldmask':'places.location'},
   body:JSON.stringify({textQuery:address,languageCode:'de',regionCode:'de',pageSize:1})});
  if(!res.ok){logEvent('warn','address_lookup_failed',{provider:'google',reason:'bias',status:res.status});return remember(null,ADDRESS_BIAS_MISS_SECONDS)}
  const location=(await res.json() as {places?:Array<{location?:{latitude?:unknown;longitude?:unknown}}>}).places?.[0]?.location;
  if(location&&Number.isFinite(location.latitude)&&Number.isFinite(location.longitude))
   center={latitude:location.latitude as number,longitude:location.longitude as number};
 }catch(error){logEvent('warn','address_lookup_failed',{provider:'google',reason:'bias',errorName:errorName(error)});return remember(null,ADDRESS_BIAS_MISS_SECONDS)}
 const seconds=center?ADDRESS_BIAS_HIT_SECONDS:ADDRESS_BIAS_MISS_SECONDS;
 try{await cache?.put(cacheKey,new Response(JSON.stringify(center),{headers:{'content-type':'application/json','cache-control':`max-age=${seconds}`}}))}catch{}
 return remember(center,seconds);
}

// Shared by both lookup routes: method, same-origin browser call, the limit, then the request body and the tenant.
type AddressRequest={tenantId:string;sessionToken:string;body:Record<string,unknown>;address:string|null};
async function addressRequest(req:Request,env:Env):Promise<{error:Response}|{lookup:AddressRequest}>{
 if(req.method!=='POST')return {error:json({error:'Method not allowed'},405,'method_not_allowed')};
 // Another website must not run its address search on this restaurant's key from its visitors' browsers.
 const origin=req.headers.get('origin');
 if((origin&&origin!==new URL(req.url).origin)||req.headers.get('sec-fetch-site')==='cross-site')
  return {error:json({error:'Nicht erlaubt.'},403,'forbidden_origin')};
 const limited=await rateLimited(req,env,'address_lookup');
 if(limited)return {error:limited};
 const body=await req.json().catch(()=>null) as Record<string,unknown>|null;
 if(!body||typeof body!=='object'||!isUuid(body.tenantId)||typeof body.sessionToken!=='string'||!PLACES_SESSION.test(body.sessionToken))
  return {error:json({error:'Ungültige Anfrage.'},400,'invalid_input')};
 requestTenants.set(req,body.tenantId);
 let tenant:{address_line1?:string|null;postal_code?:string|null;city?:string|null}|undefined;
 try{
  const res=await db(env,`tenants?id=eq.${encodeURIComponent(body.tenantId)}&is_active=eq.true&select=address_line1,postal_code,city&limit=1`);
  if(!res.ok)return {error:addressJson({error:ADDRESS_UNAVAILABLE},503,'db_unavailable')};
  tenant=(await res.json() as Array<typeof tenant>)[0];
 }catch{return {error:addressJson({error:ADDRESS_UNAVAILABLE},503,'db_unavailable')}}
 if(!tenant)return {error:json({error:'Restaurant fehlt.'},404,'not_found')};
 const place=[tenant.postal_code,tenant.city].map(v=>v?.trim()).filter(Boolean).join(' ');
 const address=place?[tenant.address_line1?.trim(),place].filter(Boolean).join(', '):null;
 return {lookup:{tenantId:body.tenantId,sessionToken:body.sessionToken,body,address}};
}
function placesFailed(res:Response,reason:'autocomplete'|'details'){
 logEvent('warn','address_lookup_failed',{provider:'google',reason,status:res.status});
 return addressJson({error:ADDRESS_UNAVAILABLE},502,res.status>=500?'provider_unavailable':'provider_rejected');
}
const placesText=(value:unknown)=>typeof value==='string'?value.trim().slice(0,ADDRESS_INPUT_MAX):'';

async function addressSuggestions(req:Request,env:Env){
 const checked=await addressRequest(req,env);
 if('error' in checked)return checked.error;
 const {lookup}=checked,input=typeof lookup.body.input==='string'?lookup.body.input.trim():'';
 if(input.length<ADDRESS_INPUT_MIN||input.length>ADDRESS_INPUT_MAX)return json({error:'Ungültige Anfrage.'},400,'invalid_input');
 const center=lookup.address?await addressBiasCenter(env,lookup.address):null;
 let res:Response;
 try{
  res=await fetch(`${PLACES_API}/places:autocomplete`,{method:'POST',signal:AbortSignal.timeout(PLACES_TIMEOUT_MS),
   headers:{'content-type':'application/json','x-goog-api-key':env.GOOGLE_MAPS_API_KEY!,
    'x-goog-fieldmask':'suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat'},
   body:JSON.stringify({input,sessionToken:lookup.sessionToken,languageCode:'de',regionCode:'de',includedRegionCodes:['de'],
    ...(center?{locationBias:{circle:{center,radius:ADDRESS_BIAS_RADIUS_M}}}:{})})});
 }catch(error){logEvent('warn','address_lookup_failed',{provider:'google',reason:'autocomplete',errorName:errorName(error)});return addressJson({error:ADDRESS_UNAVAILABLE},502,'provider_unavailable')}
 if(!res.ok)return placesFailed(res,'autocomplete');
 type Prediction={placeId?:unknown;structuredFormat?:{mainText?:{text?:unknown};secondaryText?:{text?:unknown}}};
 const data=await res.json().catch(()=>null) as {suggestions?:Array<{placePrediction?:Prediction}>}|null;
 const suggestions=(Array.isArray(data?.suggestions)?data!.suggestions:[]).map(s=>s?.placePrediction)
  .filter((p):p is Prediction=>typeof p?.placeId==='string'&&PLACE_ID.test(p.placeId)&&Boolean(placesText(p.structuredFormat?.mainText?.text)))
  .slice(0,5).map(p=>({placeId:p.placeId as string,mainText:placesText(p.structuredFormat?.mainText?.text),
   secondaryText:placesText(p.structuredFormat?.secondaryText?.text).replace(/,?\s*Deutschland$/,'')}));
 return addressJson({suggestions});
}

// A selected suggestion as the four checkout fields. Anything outside Germany is no delivery address; a missing
// part stays empty for the customer to fill in, and the shop and the database check the result as typed by hand.
type PlaceComponent={longText?:unknown;shortText?:unknown;types?:unknown};
function placeAddress(components:PlaceComponent[]){
 const part=(...types:string[])=>{
  for(const type of types){const found=components.find(c=>Array.isArray(c?.types)&&c.types.includes(type));if(found)return placesText(found.longText)}
  return '';
 };
 const country=components.find(c=>Array.isArray(c?.types)&&c.types.includes('country'));
 if(country&&placesText(country.shortText).toUpperCase()!=='DE')return null;
 const address={street:part('route'),houseNumber:part('street_number'),postalCode:part('postal_code'),
  city:part('locality','postal_town','administrative_area_level_3','sublocality_level_1')};
 return address.street||address.postalCode?address:null;
}

async function addressDetails(req:Request,env:Env){
 const checked=await addressRequest(req,env);
 if('error' in checked)return checked.error;
 const {lookup}=checked,placeId=lookup.body.placeId;
 if(typeof placeId!=='string'||!PLACE_ID.test(placeId))return json({error:'Ungültige Anfrage.'},400,'invalid_input');
 const query=new URLSearchParams({languageCode:'de',regionCode:'de',sessionToken:lookup.sessionToken});
 let res:Response;
 try{
  res=await fetch(`${PLACES_API}/places/${placeId}?${query}`,{signal:AbortSignal.timeout(PLACES_TIMEOUT_MS),
   headers:{'x-goog-api-key':env.GOOGLE_MAPS_API_KEY!,'x-goog-fieldmask':'addressComponents'}});
 }catch(error){logEvent('warn','address_lookup_failed',{provider:'google',reason:'details',errorName:errorName(error)});return addressJson({error:ADDRESS_UNAVAILABLE},502,'provider_unavailable')}
 if(!res.ok)return placesFailed(res,'details');
 const data=await res.json().catch(()=>null) as {addressComponents?:unknown}|null;
 const address=placeAddress(Array.isArray(data?.addressComponents)?data!.addressComponents as PlaceComponent[]:[]);
 return addressJson({address});
}

async function addressRoute(req:Request,env:Env,path:string){
 if(path==='/api/address/status'){
  if(req.method!=='GET'&&req.method!=='HEAD')return json({error:'Method not allowed'},405,'method_not_allowed');
  const response=json({enabled:addressLookupEnabled(env)});
  response.headers.set('cache-control','no-store');
  return response;
 }
 if(!addressLookupEnabled(env)){
  const response=json({enabled:false});
  response.headers.set('cache-control','no-store');
  return response;
 }
 return path==='/api/address/autocomplete'?addressSuggestions(req,env):addressDetails(req,env);
}

// Mobile number verification by SMS code (docs/HANDYNUMMER_BESTAETIGUNG.md). The signed-in customer asks for a code;
// start_phone_verification_v1 checks the number (German mobile only), the account and the number's other accounts,
// counts the send against phone_code_send (network, account, number, platform) and returns a fresh code, which this
// Worker sends through the SMS provider. The customer enters it in the shop (verify_phone_code_v1, no Worker). Switched
// on by SMS_PROVIDER=seven with the SMS_API_KEY secret; without them nothing is sent and the shop hides the step.
// Neither the number nor the code is ever logged.
const SEVEN_SMS_API='https://gateway.seven.io/api/sms';
const SMS_TIMEOUT_MS=8000;
// An alphanumeric sender of at most 11 characters (what German networks show); otherwise the provider's default.
const SMS_SENDER=/^[A-Za-z0-9 .-]{1,11}$/;
const PHONE_INPUT_MAX=40;
const PHONE_UNAVAILABLE='Die Bestätigung per SMS ist gerade nicht verfügbar. Bitte versuche es später erneut.';
const phoneVerificationEnabled=(env:Env)=>env.SMS_PROVIDER==='seven'&&Boolean(env.SMS_API_KEY);
function phoneJson(body:Record<string,unknown>,status=200,errorClass?:string){
 const response=json({enabled:true,...body},status,errorClass);
 response.headers.set('cache-control','no-store');
 return response;
}
// The user of the shop's access token, asked from Supabase Auth (so a revoked session no longer counts).
async function tokenUser(env:Env,req:Request):Promise<string|null|undefined>{
 const user=await accountUser(env,req);
 return user&&user.id;
}
// One character outside the GSM-7 alphabet makes the SMS UCS-2 (70 characters a segment), so the restaurant's name
// keeps only GSM-7: letters with other accents lose them (ş→s, ğ→g, İ→I), anything else is dropped.
const GSM7_BASIC='@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXTENSION='^{}\\[~]|€';
const GSM7_FALLBACK:Record<string,string>={ı:'i',ł:'l',Ł:'L',đ:'d',Đ:'D',œ:'oe',Œ:'OE','‘':"'",'’':"'",'“':'"','”':'"','–':'-','—':'-'};
const isGsm7=(c:string)=>GSM7_BASIC.includes(c)||GSM7_EXTENSION.includes(c);
function gsm7Name(name:string){
 let out='';
 for(const c of name){
  const plain=isGsm7(c)?c:GSM7_FALLBACK[c]??c.normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  out+=[...plain].every(isGsm7)?plain:' ';
 }
 return out.replace(/ +/g,' ').trim().slice(0,40).trim();
}
// The code and the restaurant's name, within one GSM-7 SMS (160 septets; the name is at most 40 characters).
function smsText(code:string,tenantName:unknown){
 const name=typeof tenantName==='string'&&gsm7Name(tenantName)||'den Shop';
 return `${code} ist dein Bestätigungscode für ${name}. Er gilt 10 Minuten. Gib ihn nicht weiter.`;
}
async function sendSms(env:Env,phone:string,text:string):Promise<boolean>{
 const form=new URLSearchParams({to:phone.replace(/^\+/,''),text});
 const sender=env.SMS_SENDER?.trim();
 if(sender&&SMS_SENDER.test(sender))form.set('from',sender);
 try{
  const res=await fetch(SEVEN_SMS_API,{method:'POST',signal:AbortSignal.timeout(SMS_TIMEOUT_MS),
   headers:{'x-api-key':env.SMS_API_KEY!,accept:'application/json','content-type':'application/x-www-form-urlencoded'},body:form});
  const data=res.ok?await res.json().catch(()=>null) as {success?:unknown}|null:null;
  // seven answers 200 with its own return code: "100" means accepted for sending.
  if(String(data?.success)==='100')return true;
  logEvent('warn','sms_send_failed',{provider:'seven',status:res.status,reason:data?.success===undefined?undefined:`code_${String(data.success).slice(0,8)}`});
  return false;
 }catch(error){logEvent('warn','sms_send_failed',{provider:'seven',errorName:errorName(error)});return false}
}

const PHONE_REFUSALS:Record<string,[number,string,string]>={
 invalid_phone:[400,'invalid_input','Bitte gib eine deutsche Handynummer an, z. B. 0151 23456789.'],
 no_customer:[404,'not_found','Dein Kundenkonto wurde nicht gefunden. Bitte melde dich erneut an.'],
 already_verified:[409,'conflict','Deine Handynummer ist bereits bestätigt.'],
 phone_taken:[409,'conflict','Diese Handynummer ist bereits mit einem anderen Kundenkonto bestätigt. Pro Person ist nur ein Kundenkonto möglich. Melde dich mit diesem Konto an oder wende dich an das Restaurant.'],
};
async function sendPhoneCode(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 // Another website must not send SMS on this restaurant's account from its visitors' browsers.
 const origin=req.headers.get('origin');
 if((origin&&origin!==new URL(req.url).origin)||req.headers.get('sec-fetch-site')==='cross-site')
  return json({error:'Nicht erlaubt.'},403,'forbidden_origin');
 const body=await req.json().catch(()=>null) as {tenantId?:unknown;phone?:unknown}|null;
 if(!body||!isUuid(body.tenantId)||typeof body.phone!=='string'||!body.phone.trim()||body.phone.length>PHONE_INPUT_MAX)
  return json({error:'Ungültige Anfrage.'},400,'invalid_input');
 requestTenants.set(req,body.tenantId);
 const userId=await tokenUser(env,req);
 if(userId===undefined)return phoneJson({error:PHONE_UNAVAILABLE},503,'auth_unavailable');
 if(!userId)return json({error:'Bitte melde dich an, um deine Handynummer zu bestätigen.'},401,'unauthorized');
 let started:{status?:unknown;code?:unknown;phone?:unknown;tenantName?:unknown;retryAfterSeconds?:unknown;expiresInSeconds?:unknown};
 try{
  const res=await rpc(env,'start_phone_verification_v1',{p_tenant_id:body.tenantId,p_auth_user_id:userId,p_phone:body.phone,p_client_ip:req.headers.get('cf-connecting-ip')});
  if(!res.ok)return phoneJson({error:PHONE_UNAVAILABLE},503,'db_unavailable');
  started=await res.json();
 }catch{return phoneJson({error:PHONE_UNAVAILABLE},503,'db_unavailable')}
 if(started?.status==='rate_limited'){
  const wait=Number.isInteger(started.retryAfterSeconds)&&(started.retryAfterSeconds as number)>0?started.retryAfterSeconds as number:60;
  const response=json({error:'Zu viele Codes in kurzer Zeit. Bitte warte etwas und versuche es dann erneut.',code:'rate_limited',retryAfterSeconds:wait},429,'rate_limited');
  response.headers.set('retry-after',String(wait));
  return response;
 }
 const refusal=typeof started?.status==='string'?PHONE_REFUSALS[started.status]:undefined;
 if(refusal)return phoneJson({error:refusal[2],code:started.status},refusal[0],refusal[1]);
 if(started?.status!=='ok'||typeof started.code!=='string'||!/^[0-9]{6}$/.test(started.code)||typeof started.phone!=='string')
  return phoneJson({error:PHONE_UNAVAILABLE},503,'db_unavailable');
 if(!await sendSms(env,started.phone,smsText(started.code,started.tenantName)))
  return phoneJson({error:'Die SMS konnte nicht verschickt werden. Bitte prüfe die Nummer oder versuche es später erneut.'},502,'provider_unavailable');
 return phoneJson({sent:true,phone:started.phone,expiresInSeconds:Number.isInteger(started.expiresInSeconds)?started.expiresInSeconds:600});
}
async function phoneRoute(req:Request,env:Env,path:string){
 if(path==='/api/phone/status'){
  if(req.method!=='GET'&&req.method!=='HEAD')return json({error:'Method not allowed'},405,'method_not_allowed');
  const response=json({enabled:phoneVerificationEnabled(env)});
  response.headers.set('cache-control','no-store');
  return response;
 }
 if(!phoneVerificationEnabled(env)){
  const response=json({enabled:false,error:PHONE_UNAVAILABLE},503,'config_missing');
  response.headers.set('cache-control','no-store');
  return response;
 }
 return sendPhoneCode(req,env);
}

// Newsletter with double opt-in (docs/KUNDEN_NEWSLETTER.md). The shop sends a sign-up here (checkbox at checkout or the
// page /newsletter); request_newsletter_subscription_v1 decides, the Worker mails the confirmation link through Resend.
// The answer is the same whether the address is new, waiting or already confirmed, so nobody learns who is on the list.
// Confirm and unsubscribe need no login: the token from the e-mail is the credential. Address and tokens never reach a
// log or an answer. A sign-up from the customer account (source "account", tab Newsletter under Mein Konto) needs the
// customer's access token and always uses the account's confirmed e-mail address, never one from the request.
const NEWSLETTER_UNAVAILABLE='Die Newsletter-Anmeldung ist gerade nicht verfügbar. Bitte versuche es später erneut.';
const NEWSLETTER_EMAIL=/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
const NEWSLETTER_TOKEN=/^[0-9a-f]{64}$/;
const UNSUBSCRIBE_TOKEN=/^[0-9a-f]{96}$/;
const NEWSLETTER_MAIL_TIMEOUT_MS=10000;
const NEWSLETTER_REFUSALS:Record<string,[number,string,string]>={
 invalid_email:[400,'invalid_input','Bitte gib eine gültige E-Mail-Adresse an.'],
 disabled:[404,'not_found','Dieses Restaurant bietet gerade keinen Newsletter an.'],
 outdated_consent:[409,'conflict','Der Text zur Einwilligung hat sich geändert. Bitte lade die Seite neu und melde dich erneut an.'],
};
type NewsletterRequest={status?:unknown;subscriberId?:unknown;email?:unknown;token?:unknown;unsubscribeToken?:unknown;expiresAt?:unknown;
 requestCount?:unknown;tenantName?:unknown;timezone?:unknown;sender?:NewsletterSender;retryAfterSeconds?:unknown};
function newsletterJson(body:Record<string,unknown>,status=200,errorClass?:string){
 const response=json(body,status,errorClass);
 response.headers.set('cache-control','no-store');
 return response;
}
async function sendConfirmationMail(env:Env,origin:string,r:NewsletterRequest):Promise<'sent'|'sender_missing'|string>{
 const tenantName=typeof r.tenantName==='string'?r.tenantName:'';
 const from=newsletterFrom(r.sender,tenantName,env.NEWSLETTER_FROM);
 if(!from)return 'sender_missing';
 const links=newsletterLinks(origin,r.token as string,r.unsubscribeToken as string);
 const mail=confirmationMail({tenantName,timezone:typeof r.timezone==='string'?r.timezone:null,expiresAt:String(r.expiresAt)},links);
 const response=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(NEWSLETTER_MAIL_TIMEOUT_MS),
  // One key per issued link: a retried request is not sent twice, a new sign-up is.
  headers:{authorization:`Bearer ${env.RESEND_API_KEY}`,'content-type':'application/json','idempotency-key':`newsletter-confirmation/${r.subscriberId}/${r.requestCount}`},
  body:JSON.stringify({from:from.from,to:[r.email],subject:mail.subject,text:mail.text,html:mail.html,...(from.replyTo?{reply_to:from.replyTo}:{}),
   headers:{'List-Unsubscribe':`<${links.oneClick}>`,'List-Unsubscribe-Post':'List-Unsubscribe=One-Click'}})}).catch(()=>null);
 return response?.ok?'sent':response?`resend_${response.status}`:'resend_unreachable';
}
// The signed-in customer of the shop's access token, asked from Supabase Auth (so a revoked session no longer counts):
// id and confirmed e-mail address (null when the account has none). null: no valid token; undefined: Auth unreachable.
async function accountUser(env:Env,req:Request):Promise<{id:string;email:string|null}|null|undefined>{
 const token=/^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(req.headers.get('authorization')??'')?.[1];
 if(!token)return null;
 try{
  const res=await fetch(`${env.SUPABASE_URL.replace(/\/+$/,'')}/auth/v1/user`,{headers:{apikey:env.SUPABASE_ANON_KEY||env.SUPABASE_SERVICE_ROLE_KEY,authorization:`Bearer ${token}`}});
  if(res.status===401||res.status===403)return null;
  if(!res.ok)return undefined;
  const user=await res.json() as {id?:unknown;email?:unknown;email_confirmed_at?:unknown};
  if(!isUuid(user.id))return null;
  const email=typeof user.email==='string'&&user.email_confirmed_at?user.email.trim():'';
  return {id:user.id,email:email||null};
 }catch{return undefined}
}
async function subscribeNewsletter(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 // Another website must not send confirmation e-mails on this restaurant's account from its visitors' browsers.
 const origin=req.headers.get('origin');
 if((origin&&origin!==new URL(req.url).origin)||req.headers.get('sec-fetch-site')==='cross-site')
  return json({error:'Nicht erlaubt.'},403,'forbidden_origin');
 const body=await req.json().catch(()=>null) as {tenantId?:unknown;email?:unknown;source?:unknown;consentVersion?:unknown}|null;
 if(!body||!isUuid(body.tenantId)||(body.source!=='checkout'&&body.source!=='shop_form'&&body.source!=='account')||typeof body.consentVersion!=='string'||body.consentVersion.length>40)
  return json({error:'Ungültige Anfrage.'},400,'invalid_input');
 requestTenants.set(req,body.tenantId);
 let actor:string|null=null;
 if(body.source==='account'){
  const user=await accountUser(env,req);
  if(user===undefined)return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'auth_unavailable');
  if(!user)return newsletterJson({error:'Bitte melde dich erneut an.',code:'unauthorized'},401,'unauthorized');
  if(!user.email)return newsletterJson({error:'Bitte bestätige zuerst die E-Mail-Adresse deines Kontos.',code:'email_unconfirmed'},409,'conflict');
  body.email=user.email;actor=user.id;
 }
 if(typeof body.email!=='string'||body.email.trim().length>254||!NEWSLETTER_EMAIL.test(body.email.trim()))
  return newsletterJson({error:NEWSLETTER_REFUSALS.invalid_email[2],code:'invalid_email'},400,'invalid_input');
 if(!env.RESEND_API_KEY)return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'config_missing');
 let r:NewsletterRequest;
 try{
  const res=await rpc(env,'request_newsletter_subscription_v1',{p_tenant_id:body.tenantId,p_email:body.email.trim(),p_source:body.source,
   p_consent_version:body.consentVersion,p_client_ip:req.headers.get('cf-connecting-ip'),...(actor?{p_actor_user_id:actor}:{})});
  if(!res.ok)return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'db_unavailable');
  r=await res.json();
 }catch{return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'db_unavailable')}
 if(r?.status==='rate_limited'){
  const wait=Number.isInteger(r.retryAfterSeconds)&&(r.retryAfterSeconds as number)>0?r.retryAfterSeconds as number:60;
  const response=newsletterJson({error:'Zu viele Anmeldungen in kurzer Zeit. Bitte warte etwas und versuche es dann erneut.',code:'rate_limited',retryAfterSeconds:wait},429,'rate_limited');
  response.headers.set('retry-after',String(wait));
  return response;
 }
 const refusal=typeof r?.status==='string'?NEWSLETTER_REFUSALS[r.status]:undefined;
 if(refusal)return newsletterJson({error:refusal[2],code:r.status},refusal[0],refusal[1]);
 if(r?.status==='skip')return newsletterJson({status:'check_mail'});
 if(r?.status!=='send'||!isUuid(r.subscriberId)||typeof r.email!=='string'||typeof r.token!=='string'||!NEWSLETTER_TOKEN.test(r.token)
  ||typeof r.unsubscribeToken!=='string'||!UNSUBSCRIBE_TOKEN.test(r.unsubscribeToken)||!Number.isInteger(r.requestCount)||typeof r.expiresAt!=='string')
  return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'db_unavailable');
 const sent=await sendConfirmationMail(env,new URL(req.url).origin,r);
 if(sent==='sent')return newsletterJson({status:'check_mail'});
 logEvent(sent==='sender_missing'?'error':'warn','newsletter_mail',{outcome:'failed',reason:sent,tenantId:body.tenantId});
 return newsletterJson({error:'Die Bestätigungs-E-Mail konnte nicht verschickt werden. Bitte versuche es später erneut.'},sent==='sender_missing'?503:502,
  sent==='sender_missing'?'config_missing':'provider_unavailable');
}
// confirmed and already_confirmed: 200; expired: 410; invalid: 404. The restaurant's name only for a known link.
async function newsletterToken(req:Request,env:Env,name:string,args:Record<string,unknown>){
 let r:{status?:unknown;tenantName?:unknown};
 try{
  const res=await rpc(env,name,args);
  if(!res.ok)return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'db_unavailable');
  r=await res.json();
 }catch{return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'db_unavailable')}
 const status=typeof r?.status==='string'?r.status:'';
 const tenantName=typeof r.tenantName==='string'?r.tenantName:null;
 if(['confirmed','already_confirmed','unsubscribed','already_unsubscribed'].includes(status))return newsletterJson({status,tenantName});
 if(status==='expired')return newsletterJson({status,tenantName},410,'expired');
 if(status==='invalid')return newsletterJson({status},404,'not_found');
 return newsletterJson({error:NEWSLETTER_UNAVAILABLE},503,'db_unavailable');
}
async function confirmNewsletter(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 const body=await req.json().catch(()=>null) as {token?:unknown}|null;
 if(typeof body?.token!=='string'||!NEWSLETTER_TOKEN.test(body.token))return newsletterJson({status:'invalid'},404,'not_found');
 return newsletterToken(req,env,'confirm_newsletter_subscription_v1',{p_token:body.token,p_client_ip:req.headers.get('cf-connecting-ip')});
}
// The page /newsletter/abmelden posts {token}; a mail program's one-click unsubscribe (RFC 8058) posts
// "List-Unsubscribe=One-Click" to the link of the List-Unsubscribe header, with the token in the query.
async function unsubscribeNewsletter(req:Request,env:Env,url:URL){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 const query=url.searchParams.get('token');
 const token=query??(await req.json().catch(()=>null) as {token?:unknown}|null)?.token;
 if(typeof token!=='string'||!UNSUBSCRIBE_TOKEN.test(token))return newsletterJson({status:'invalid'},404,'not_found');
 return newsletterToken(req,env,'unsubscribe_newsletter_v1',{p_token:token,p_source:query===null?'unsubscribe_link':'one_click',
  p_client_ip:req.headers.get('cf-connecting-ip')});
}
function newsletterRoute(req:Request,env:Env,url:URL){
 if(url.pathname==='/api/newsletter/subscribe')return subscribeNewsletter(req,env);
 if(url.pathname==='/api/newsletter/confirm')return confirmNewsletter(req,env);
 return unsubscribeNewsletter(req,env,url);
}

// Parent/guardian confirmation (docs/KUNDENKONTO_ALTER.md): one double opt-in for the customer account of a
// 14/15-year-old (age step under Mein Konto) and the raffle lot of a student under 18 (/schueler). The page stores the
// guardian's name and address (declare_my_age_v1 or register_as_student_v1) and then asks here for the e-mail. The
// Worker checks the customer's session, request_guardian_confirmation_v1 hands it a new link (only its SHA-256 stays in
// the database) and the Worker mails it through Resend with the newsletter's sender rules. The guardian's click on
// /eltern/bestaetigen posts the token to /api/guardian/confirm; no login, the token is the credential. Addresses and
// tokens never reach a log or the child's browser.
const GUARDIAN_UNAVAILABLE='Das hat gerade nicht geklappt. Bitte versuche es später erneut.';
const GUARDIAN_REFUSALS:Record<string,[number,string,string]>={
 not_requested:[404,'not_found','Bitte gib zuerst Name und E-Mail-Adresse deiner Eltern an.'],
 already_confirmed:[409,'conflict','Deine Eltern haben schon bestätigt.'],
 closed:[410,'expired','Der Teilnahmeschluss der Verlosung ist vorbei.'],
};
type GuardianRequestRow={status?:unknown;consentId?:unknown;token?:unknown;guardianName?:unknown;guardianEmail?:unknown;customerName?:unknown;
 pending?:{account?:unknown;raffle?:unknown};expiresAt?:unknown;requestCount?:unknown;tenantName?:unknown;timezone?:unknown;sender?:NewsletterSender;retryAfterSeconds?:unknown};
async function sendGuardianMail(env:Env,origin:string,r:GuardianRequestRow):Promise<'sent'|'sender_missing'|string>{
 const tenantName=typeof r.tenantName==='string'?r.tenantName:'';
 const from=newsletterFrom(r.sender,tenantName,env.NEWSLETTER_FROM);
 if(!from)return 'sender_missing';
 const mail=guardianMail({tenantName,timezone:typeof r.timezone==='string'?r.timezone:null,expiresAt:String(r.expiresAt),
  guardianName:typeof r.guardianName==='string'?r.guardianName:'',customerName:typeof r.customerName==='string'?r.customerName:null,
  pending:{account:r.pending?.account===true,raffle:r.pending?.raffle===true}},guardianLinks(origin,r.token as string));
 const response=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(NEWSLETTER_MAIL_TIMEOUT_MS),
  // One key per issued link: a retried request is not sent twice, a new link is.
  headers:{authorization:`Bearer ${env.RESEND_API_KEY}`,'content-type':'application/json','idempotency-key':`guardian-confirmation/${r.consentId}/${r.requestCount}`},
  body:JSON.stringify({from:from.from,to:[r.guardianEmail],subject:mail.subject,text:mail.text,html:mail.html,...(from.replyTo?{reply_to:from.replyTo}:{})})}).catch(()=>null);
 return response?.ok?'sent':response?`resend_${response.status}`:'resend_unreachable';
}
async function requestGuardianMail(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 // Another website must not send e-mails on this restaurant's account from its visitors' browsers.
 const origin=req.headers.get('origin');
 if((origin&&origin!==new URL(req.url).origin)||req.headers.get('sec-fetch-site')==='cross-site')
  return json({error:'Nicht erlaubt.'},403,'forbidden_origin');
 const body=await req.json().catch(()=>null) as {tenantId?:unknown}|null;
 if(!body||!isUuid(body.tenantId))return json({error:'Ungültige Anfrage.'},400,'invalid_input');
 requestTenants.set(req,body.tenantId);
 const user=await accountUser(env,req);
 if(user===undefined)return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'auth_unavailable');
 if(!user)return newsletterJson({error:'Bitte melde dich erneut an.',code:'unauthorized'},401,'unauthorized');
 if(!env.RESEND_API_KEY)return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'config_missing');
 let r:GuardianRequestRow;
 try{
  const res=await rpc(env,'request_guardian_confirmation_v1',{p_tenant_id:body.tenantId,p_user_id:user.id});
  if(!res.ok)return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'db_unavailable');
  r=await res.json();
 }catch{return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'db_unavailable')}
 if(r?.status==='rate_limited'){
  const wait=Number.isInteger(r.retryAfterSeconds)&&(r.retryAfterSeconds as number)>0?r.retryAfterSeconds as number:60;
  const response=newsletterJson({error:'Gerade erst verschickt. Bitte warte etwas und versuche es dann erneut.',code:'rate_limited',retryAfterSeconds:wait},429,'rate_limited');
  response.headers.set('retry-after',String(wait));
  return response;
 }
 const refusal=typeof r?.status==='string'?GUARDIAN_REFUSALS[r.status]:undefined;
 if(refusal)return newsletterJson({error:refusal[2],code:r.status},refusal[0],refusal[1]);
 if(r?.status!=='send'||!isUuid(r.consentId)||typeof r.token!=='string'||!NEWSLETTER_TOKEN.test(r.token)||typeof r.guardianEmail!=='string'
  ||!NEWSLETTER_EMAIL.test(r.guardianEmail)||!Number.isInteger(r.requestCount)||typeof r.expiresAt!=='string')
  return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'db_unavailable');
 const sent=await sendGuardianMail(env,new URL(req.url).origin,r);
 if(sent==='sent')return newsletterJson({status:'sent',expiresAt:r.expiresAt});
 logEvent(sent==='sender_missing'?'error':'warn','guardian_mail',{outcome:'failed',reason:sent,tenantId:body.tenantId});
 return newsletterJson({error:'Die E-Mail an deine Eltern konnte nicht verschickt werden. Bitte versuche es später erneut.'},sent==='sender_missing'?503:502,
  sent==='sender_missing'?'config_missing':'provider_unavailable');
}
// confirmed, already_confirmed and raffle_onsite: 200; expired and closed: 410; invalid: 404.
async function confirmGuardian(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 const body=await req.json().catch(()=>null) as {token?:unknown}|null;
 if(typeof body?.token!=='string'||!NEWSLETTER_TOKEN.test(body.token))return newsletterJson({status:'invalid'},404,'not_found');
 let r:{status?:unknown;tenantName?:unknown;customerName?:unknown;confirmed?:{account?:unknown;raffle?:unknown}};
 try{
  const res=await rpc(env,'confirm_guardian_v1',{p_token:body.token});
  if(!res.ok)return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'db_unavailable');
  r=await res.json();
 }catch{return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'db_unavailable')}
 const status=typeof r?.status==='string'?r.status:'';
 const tenantName=typeof r.tenantName==='string'?r.tenantName:null;
 const customerName=typeof r.customerName==='string'?r.customerName:null;
 const confirmed={account:r.confirmed?.account===true,raffle:r.confirmed?.raffle===true};
 if(status==='confirmed'||status==='already_confirmed')return newsletterJson({status,tenantName,customerName,confirmed});
 if(status==='raffle_onsite')return newsletterJson({status,tenantName,customerName,confirmed:{account:false,raffle:false}});
 if(status==='expired'||status==='closed')return newsletterJson({status,tenantName},410,'expired');
 if(status==='invalid')return newsletterJson({status},404,'not_found');
 return newsletterJson({error:GUARDIAN_UNAVAILABLE},503,'db_unavailable');
}
function guardianRoute(req:Request,env:Env,url:URL){
 if(url.pathname==='/api/guardian/mail')return requestGuardianMail(req,env);
 return confirmGuardian(req,env);
}

// Werbe-Tracking consent (docs/WERBE_TRACKING.md): the shop logs each decision of its consent banner here, with the
// random consent ID of the browser; record_tracking_consent_v1 checks the text version and the vendors and keeps the
// network only as HMAC. No login: the decision is the visitor's own and identifies nobody.
const CONSENT_UNAVAILABLE='Deine Auswahl konnte gerade nicht gespeichert werden. Bitte versuche es später erneut.';
const CONSENT_VENDORS=['meta','tiktok','google_ads','google_analytics'];
const CONSENT_REFUSALS:Record<string,[number,string,string]>={
 invalid:[400,'invalid_input','Ungültige Anfrage.'],
 disabled:[404,'not_found','Dieser Shop nutzt kein Werbe-Tracking.'],
 outdated_consent:[409,'conflict','Der Text zur Einwilligung hat sich geändert. Bitte entscheide erneut.'],
};
async function recordConsent(req:Request,env:Env){
 if(req.method!=='POST')return json({error:'Method not allowed'},405,'method_not_allowed');
 // Another website must not write decisions into this restaurant's log from its visitors' browsers.
 const origin=req.headers.get('origin');
 if((origin&&origin!==new URL(req.url).origin)||req.headers.get('sec-fetch-site')==='cross-site')
  return json({error:'Nicht erlaubt.'},403,'forbidden_origin');
 const body=await req.json().catch(()=>null) as {tenantId?:unknown;consentId?:unknown;marketing?:unknown;textVersion?:unknown;source?:unknown}|null;
 const marketing=body?.marketing;
 if(!body||!isUuid(body.tenantId)||!isUuid(body.consentId)||(body.source!=='shop_banner'&&body.source!=='shop_settings')
  ||typeof body.textVersion!=='string'||body.textVersion.length>40||!marketing||typeof marketing!=='object'||Array.isArray(marketing)
  ||!Object.keys(marketing).length||Object.entries(marketing).some(([k,v])=>!CONSENT_VENDORS.includes(k)||typeof v!=='boolean'))
  return newsletterJson({error:'Ungültige Anfrage.',code:'invalid'},400,'invalid_input');
 requestTenants.set(req,body.tenantId);
 let r:{status?:unknown;action?:unknown;recordedAt?:unknown;retryAfterSeconds?:unknown};
 try{
  const res=await rpc(env,'record_tracking_consent_v1',{p_tenant_id:body.tenantId,p_consent_id:body.consentId,p_marketing:marketing,
   p_text_version:body.textVersion,p_source:body.source,p_client_ip:req.headers.get('cf-connecting-ip')});
  if(!res.ok)return newsletterJson({error:CONSENT_UNAVAILABLE},503,'db_unavailable');
  r=await res.json();
 }catch{return newsletterJson({error:CONSENT_UNAVAILABLE},503,'db_unavailable')}
 if(r?.status==='recorded'&&typeof r.action==='string')return newsletterJson({status:'recorded',action:r.action,recordedAt:r.recordedAt});
 if(r?.status==='rate_limited'){
  const wait=Number.isInteger(r.retryAfterSeconds)&&(r.retryAfterSeconds as number)>0?r.retryAfterSeconds as number:60;
  const response=newsletterJson({error:RATE_LIMITED,code:'rate_limited',retryAfterSeconds:wait},429,'rate_limited');
  response.headers.set('retry-after',String(wait));
  return response;
 }
 const refusal=typeof r?.status==='string'?CONSENT_REFUSALS[r.status]:undefined;
 if(refusal)return newsletterJson({error:refusal[2],code:r.status},refusal[0],refusal[1]);
 return newsletterJson({error:CONSENT_UNAVAILABLE},503,'db_unavailable');
}

// Sign in with Google/Apple for shop customers (docs/SOCIAL_LOGIN.md): the operator's switch, e.g. "google,apple".
// The shop offers a listed provider only while the Supabase project has it enabled too.
const AUTH_PROVIDERS=['google','apple'];
function authProviders(value:string|undefined):string[]{const wanted=new Set((value??'').toLowerCase().split(/[\s,]+/));return AUTH_PROVIDERS.filter(provider=>wanted.has(provider))}
const API_ROUTES=['/api/config','/api/storefront','/api/health','/api/payment-methods','/api/address/status','/api/address/autocomplete','/api/address/details','/api/phone/status','/api/phone/send-code','/api/newsletter/subscribe','/api/newsletter/confirm','/api/newsletter/unsubscribe','/api/guardian/mail','/api/guardian/confirm','/api/consent','/api/stripe/checkout','/api/stripe/webhook','/api/paypal/checkout','/api/paypal/return','/api/paypal/webhook'];
async function route(req:Request,env:Env,url:URL,ctx?:WaitUntil):Promise<Response>{
 if(url.pathname==='/api/config') return json({supabaseUrl:env.SUPABASE_URL,supabaseAnonKey:env.SUPABASE_ANON_KEY,authProviders:authProviders(env.AUTH_OAUTH_PROVIDERS)});
 // The shop's start data (catalog, brand, tracking configuration), kept briefly at the edge (storefrontEdge.ts, docs/SHOP_LADEZEIT.md).
 if(url.pathname==='/api/storefront'){
  const{response,tenantId}=await storefrontResponse(req,{supabaseUrl:env.SUPABASE_URL,anonKey:env.SUPABASE_ANON_KEY,authProviders:authProviders(env.AUTH_OAUTH_PROVIDERS),
   cache:(globalThis as {caches?:{default?:EdgeCache}}).caches?.default,ctx});
  if(tenantId)requestTenants.set(req,tenantId);
  if(response.status>=400)responseErrors.set(response,response.status===404?'tenant_not_found':response.status===503?'storefront_unavailable':'invalid_request');
  return response;
 }
 if(url.pathname==='/api/health') return health(req,env);
 if(url.pathname==='/api/payment-methods') return json(await checkoutProviders(env,url));
 if(url.pathname.startsWith('/api/address/')&&API_ROUTES.includes(url.pathname)) return addressRoute(req,env,url.pathname);
 if(url.pathname.startsWith('/api/phone/')&&API_ROUTES.includes(url.pathname)) return phoneRoute(req,env,url.pathname);
 if(url.pathname.startsWith('/api/newsletter/')&&API_ROUTES.includes(url.pathname)) return newsletterRoute(req,env,url);
 if(url.pathname.startsWith('/api/guardian/')&&API_ROUTES.includes(url.pathname)) return guardianRoute(req,env,url);
 if(url.pathname==='/api/consent') return recordConsent(req,env);
 const configError=isPaymentPath(url.pathname)?paymentConfigError(env):null;
 if(configError){
  const errorClass=configError.startsWith('PAYMENT_MODE')?'config_payment_mode':'config_stripe_key_mode';
  // F-06: the PayPal return is a browser navigation and must end on a shop page (nothing was reserved).
  if(url.pathname==='/api/paypal/return'&&req.method==='GET')return paypalReturnRedirect(url,'error',errorClass);
  return json({error:'Zahlungskonfiguration fehlt.'},503,errorClass);
 }
 if(url.pathname==='/api/stripe/checkout') return createCheckout(req,env);
 if(url.pathname==='/api/stripe/webhook') return stripeWebhook(req,env);
 if(url.pathname==='/api/paypal/checkout') return createPayPalCheckout(req,env);
 if(url.pathname==='/api/paypal/return') return paypalReturn(req,env);
 if(url.pathname==='/api/paypal/webhook') return paypalWebhook(req,env);
 return env.ASSETS.fetch(req);
}

// beleg.html (static assets serve it for /beleg) with RECEIPT_PAGE_HEADERS; only GET and HEAD.
async function receiptPage(req:Request,env:Env,url:URL):Promise<Response>{
 if(req.method!=='GET'&&req.method!=='HEAD')return new Response('Method not allowed',{status:405,headers:{allow:'GET, HEAD'}});
 const asset=await env.ASSETS.fetch(new Request(new URL(DIGITAL_RECEIPT_PATH,url),req));
 const headers=new Headers(asset.headers);
 for(const [name,value] of Object.entries(RECEIPT_PAGE_HEADERS))headers.set(name,value);
 return new Response(asset.body,{status:asset.status,statusText:asset.statusText,headers});
}

// The shop's index.html (the SPA fallback of the static assets) with the title, description and preview image of
// /schueler or /gewinnspiel.
async function pageWithMeta(req:Request,env:Env,origin:string,withMeta:(html:string,origin:string)=>string):Promise<Response>{
 const asset=await env.ASSETS.fetch(req);
 if(!asset.ok||!(asset.headers.get('content-type')??'').includes('text/html'))return asset;
 const headers=new Headers(asset.headers);headers.delete('content-length');headers.delete('etag');
 return new Response(req.method==='HEAD'?null:withMeta(await asset.text(),origin),{status:asset.status,headers});
}

export default {
  // Every /api request ends in one log line; an exception becomes a logged 503 instead of a Cloudflare error page.
  async fetch(req:Request,env:Env,ctx?:WaitUntil):Promise<Response>{
    const url=new URL(req.url);
    // Favicon, home-screen icon and manifest of the restaurant whose shop this host is (docs/MANDANTEN_ICON.md).
    const icon=await iconResponse(req,{app:'shop',supabaseUrl:env.SUPABASE_URL,serviceRoleKey:env.SUPABASE_SERVICE_ROLE_KEY,
     cache:(globalThis as {caches?:{default?:IconConfig['cache']}}).caches?.default});
    if(icon)return icon;
    // The restaurant's uploaded logo for the shop header (docs/SHOP_DESIGN.md).
    const logo=await logoResponse(req,{supabaseUrl:env.SUPABASE_URL,serviceRoleKey:env.SUPABASE_SERVICE_ROLE_KEY,
     cache:(globalThis as {caches?:{default?:IconConfig['cache']}}).caches?.default});
    if(logo)return logo;
    // Köfteman's student offer page (docs/SCHUELERANGEBOT.md): the shop's page with its own title and link preview.
    if(studentOfferRoute(url.pathname,url.hostname)==='page')return pageWithMeta(req,env,url.origin,withStudentOfferMeta);
    // The raffle's page for everyone from 18 (docs/GEWINNSPIEL.md): its own title, link preview and preloaded prize pictures.
    // On other businesses' domains /gewinnspiel stays the shop's start page, never the built gewinnspiel.html.
    if(isRafflePath(url.pathname))return isStudentOfferHost(url.hostname)?pageWithMeta(req,env,url.origin,withRaffleMeta)
     :env.ASSETS.fetch(new Request(new URL('/',url),req));
    // The digital receipt behind the Kundendisplay's QR code (docs/KUNDENDISPLAY.md): the built beleg.html on every
    // shop host, never indexed, cached or framed, without Referer. Its token is in the fragment and never reaches here.
    if(isDigitalReceiptPath(url.pathname))return receiptPage(req,env,url);
    if(!url.pathname.startsWith('/api/'))return env.ASSETS.fetch(req);
    const started=Date.now();let response:Response,exception:unknown;
    try{response=await route(req,env,url,ctx)}
    catch(error){exception=error;response=json({error:'Vorübergehender Fehler. Bitte erneut versuchen.'},503,'exception')}
    const status=response.status,outcome=status>=500?'server_error':status>=400?'client_error':'ok';
    logEvent(status>=500?'error':status>=400?'warn':'info','api_request',{requestId:req.headers.get('cf-ray')??crypto.randomUUID(),
     route:API_ROUTES.includes(url.pathname)?url.pathname:'unknown',method:req.method,status,outcome,
     errorClass:responseErrors.get(response)??(outcome==='ok'?undefined:outcome),errorName:exception===undefined?undefined:errorName(exception),
     tenantId:requestTenants.get(req),ms:Date.now()-started});
    return response;
  },
  // One cron trigger (wrangler.jsonc, every 5 minutes) runs the jobs that are switched on; each has its
  // own flag and runs independently: RECONCILIATION_ENABLED (with the expiry of unpaid online orders),
  // NOTIFICATION_RETRY_ENABLED, OPS_ALERTS_ENABLED. The purges of expired SMS codes, of unconfirmed newsletter
  // addresses, of tracking consent logs past their 3 years and of student data past its date run on every run.
  async scheduled(_controller:unknown,env:Env,ctx:{waitUntil(promise:Promise<unknown>):void}){
    if(env.RECONCILIATION_ENABLED==='true'){
      if(!paymentConfigError(env)){ctx.waitUntil(reconcileCheckoutAttempts(env));ctx.waitUntil(expireUnpaidOrders(env))}
      else logEvent('error','cron_job',{job:'reconciliation',outcome:'skipped',errorClass:'config_missing'});
    }
    if(env.NOTIFICATION_RETRY_ENABLED==='true')ctx.waitUntil(retryOrderNotifications(env));
    if(env.OPS_ALERTS_ENABLED==='true')ctx.waitUntil(runOpsAlerts(env));
    ctx.waitUntil(purgePhoneCodes(env));
    ctx.waitUntil(purgeNewsletter(env));
    ctx.waitUntil(purgeTrackingConsent(env));
    ctx.waitUntil(purgeStudentData(env));
  }
};
