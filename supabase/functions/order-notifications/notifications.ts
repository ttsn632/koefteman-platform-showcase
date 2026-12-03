// Order e-mails from the notification outbox. Sender, brand, timezone and texts are tenant
// data (get_order_notification_payload_v1); nothing tenant-specific lives in this file. The customer mails are
// rendered by the shared skeleton (../_shared/customer-mail.ts), the same one the admin preview and test mail use.
// Kept free of remote imports so it runs under Deno and in the Node tests alike. The payment alarms to the restaurant
// come from the owner message catalog in the restaurant's language (docs/NACHRICHTEN_SPRACHE.md), through the local
// copy of packages/messages in ../_shared/messages.
import { renderMessage, type MessageRef } from '../_shared/messages/render.ts';
import { mailHtml } from '../_shared/messages/mail.ts';
import {composeCustomerMail,mailSender,type Discount,type Item,type MailLinks,type VatBreakdown} from '../_shared/customer-mail.ts';
export {fill,itemLines,money,priceLines,vatText,withVat} from '../_shared/customer-mail.ts';

export type Env={supabaseUrl?:string;serviceRoleKey?:string;resendApiKey?:string;fallbackFrom?:string};
export type Payload={
 event:string;
 template:{key:string;subject:string;body:string;enabled:boolean;accent?:string|null;showSummary?:boolean|null}|null;
 order:{id:string;orderNumber:string;customerOrderNumber:string|null;customerName:string|null;customerEmail:string|null;orderType:string;
  paymentMethod:string;totalCents:number;deliveryFeeCents?:number;depositCents?:number;discounts?:Discount[];vatBreakdown?:VatBreakdown|null;estimatedReadyAt:string|null;items:Item[]}|null;
 tenant:{name:string;currency:string;timezone:string;phone:string|null;email:string|null;address:string|null;logoUrl?:string|null;links?:MailLinks|null};
 email:{senderName:string|null;senderEmail:string|null;replyToEmail:string|null;brandName:string|null;restaurantEmail:string|null;
  emailDomain:string|null;domainStatus:string|null;ordersLocalPart:string|null};
};
export type Mail={to:string;from:string;replyTo?:string;subject:string;text:string;html:string};
export type Rendered={ok:true;mail:Mail}|{ok:false;outcome:'skipped'|'failed'|'retry';detail:string};

const headers={'Content-Type':'application/json'};
const respond=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});

// Tenant sender first, the orders address of the tenant's domain next, both only on the tenant's
// own verified domain; the platform sender last.
export function sender(p:Payload,fallbackFrom?:string){return mailSender(p.email,p.tenant,fallbackFrom)}

// The coupon label as a catalog item for the payment alarm, so it follows the restaurant's language.
const discountItem=(d:Discount):string|MessageRef=>d.code?{key:'payment.discount_coupon',vars:{code:d.code,label:d.label}}:d.label;

export function renderCustomerMail(p:Payload,fallbackFrom?:string):Rendered{
 const o=p.order;
 if(!o)return {ok:false,outcome:'failed',detail:'order_not_found'};
 if(!o.customerEmail)return {ok:false,outcome:'skipped',detail:'no_customer_email'};
 if(!p.template)return {ok:false,outcome:'failed',detail:'unknown_event'};
 if(!p.template.enabled)return {ok:false,outcome:'skipped',detail:'disabled_by_tenant'};
 if(p.event==='preparation_started'&&!o.estimatedReadyAt)return {ok:false,outcome:'failed',detail:'missing_eta'};
 const from=sender(p,fallbackFrom);
 if(!from)return {ok:false,outcome:'failed',detail:'sender_not_configured'};
 const t=p.tenant;
 const mail=composeCustomerMail({template:p.template,order:o,
  business:{name:t.name,brandName:from.brand,currency:t.currency,timezone:t.timezone,phone:t.phone,email:t.email,address:t.address,logoUrl:t.logoUrl??null,links:t.links??null}});
 return {ok:true,mail:{to:o.customerEmail,from:from.from,replyTo:from.replyTo,...mail}};
}

// DEV-002 DB-10 / F-05: payment alerts go to the restaurant, not the customer, so staff decide.
// locale: the language of the restaurant address (message_locale_for_v1); without one the alarm is German.
export const RESTAURANT_EVENTS=['payment_late_confirmed','payment_on_cancelled_order'];
export function renderRestaurantMail(p:Payload,fallbackFrom?:string,locale:string|null='de'):Rendered{
 if(!p.order)return {ok:false,outcome:'failed',detail:'order_not_found'};
 const to=p.email.restaurantEmail;
 if(!to)return {ok:false,outcome:'failed',detail:'no_restaurant_email'};
 const from=sender(p,fallbackFrom);
 if(!from)return {ok:false,outcome:'failed',detail:'sender_not_configured'};
 const order=p.order.orderNumber,discounts=Array.isArray(p.order.discounts)?p.order.discounts:[];
 let m;
 try{
  m=p.event==='payment_on_cancelled_order'?renderMessage('payment.cancelled',locale,{order})
   :discounts.length?renderMessage('payment.late_discounts',locale,{order,discounts:discounts.map(discountItem)})
   :renderMessage('payment.late',locale,{order});
 }catch{return {ok:false,outcome:'failed',detail:'message_render_failed'}}
 return {ok:true,mail:{to,from:from.from,subject:m.subject,text:m.text,html:mailHtml(m)}};
}

// The language of the restaurant address of this outbox row's business; German when it cannot be resolved, so the
// alarm still goes out. Logs the error class only.
async function restaurantLocale(env:Env,fetcher:typeof fetch,outboxId:string,email:string|null):Promise<string>{
 try{
  const res=await fetcher(`${env.supabaseUrl!.replace(/\/+$/,'')}/rest/v1/order_notification_outbox?select=tenant_id&id=eq.${encodeURIComponent(outboxId)}`,
   {headers:{apikey:env.serviceRoleKey!,authorization:`Bearer ${env.serviceRoleKey}`}});
  if(!res.ok)throw new Error(`outbox lookup failed with ${res.status}`);
  const tenantId=(await res.json() as Array<{tenant_id?:string}>)[0]?.tenant_id;
  if(!tenantId)throw new Error('outbox row without tenant');
  const locale=await rpc(env,fetcher,'message_locale_for_v1',{p_tenant_id:tenantId,p_email:email});
  if(typeof locale!=='string'||!locale)throw new Error('no locale');
  return locale;
 }catch(e){
  console.warn(JSON.stringify({event:'message_locale_unavailable',errorName:e instanceof Error?e.name:typeof e}));
  return 'de';
 }
}

async function rpc(env:Env,fetcher:typeof fetch,name:string,body:unknown){
 const res=await fetcher(`${env.supabaseUrl!.replace(/\/+$/,'')}/rest/v1/rpc/${name}`,{method:'POST',
  headers:{apikey:env.serviceRoleKey!,authorization:`Bearer ${env.serviceRoleKey}`,'content-type':'application/json'},body:JSON.stringify(body)});
 if(!res.ok)throw new Error(`${name} failed with ${res.status}`);
 return res.json();
}

// Rate limits and provider outages are retried; other 4xx responses (e.g. an invalid
// recipient or an unverified sender domain) will not succeed on a retry.
function resendOutcome(status:number):'retry'|'failed'{return status===408||status===409||status===429||status>=500?'retry':'failed'}

export async function handle(req:Request,env:Env,fetcher:typeof fetch=fetch):Promise<Response>{
 if(req.method!=='POST')return respond({error:'Method not allowed'},405);
 if(!env.supabaseUrl||!env.serviceRoleKey||!env.resendApiKey)return respond({error:'Server configuration incomplete'},500);
 let body:{outbox_id?:string;dispatch_token?:string};
 try{body=await req.json()}catch{return respond({error:'Invalid JSON'},400)}
 if(!body.outbox_id||!body.dispatch_token)return respond({error:'Invalid dispatch'},400);
 const ids={p_id:body.outbox_id,p_dispatch_token:body.dispatch_token};
 let claimed:Array<{id:string;event:string}>|null;
 try{claimed=await rpc(env,fetcher,'claim_order_notification',ids)}catch{return respond({error:'Claim failed'},503)}
 const job=claimed?.[0];
 if(!job)return respond({duplicate:true});
 const record=(outcome:string,detail:string|null)=>rpc(env,fetcher,'record_order_notification_result_v1',{...ids,p_outcome:outcome,p_detail:detail})
  .catch(e=>{console.error(JSON.stringify({event:'notification_record_failed',errorName:e instanceof Error?e.name:typeof e}));return false});
 let rendered:Rendered;
 try{
  const payload=await rpc(env,fetcher,'get_order_notification_payload_v1',ids) as Payload|null;
  if(!payload)rendered={ok:false,outcome:'failed',detail:'outbox_not_found'};
  else if(RESTAURANT_EVENTS.includes(job.event)){
   const locale=payload.order&&payload.email.restaurantEmail?await restaurantLocale(env,fetcher,job.id,payload.email.restaurantEmail):'de';
   rendered=renderRestaurantMail(payload,env.fallbackFrom,locale);
  }
  else rendered=renderCustomerMail(payload,env.fallbackFrom);
 }catch{rendered={ok:false,outcome:'retry',detail:'payload_unavailable'}}
 if(!rendered.ok){
  await record(rendered.outcome,rendered.detail);
  return respond({[rendered.outcome]:true,detail:rendered.detail},rendered.outcome==='skipped'?200:rendered.outcome==='retry'?503:422);
 }
 const {mail}=rendered;
 let r:Response,rb:{id?:string;name?:unknown}={};
 try{
  // Same key for every attempt of this row: a retry after a lost response is not sent twice.
  r=await fetcher('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${env.resendApiKey}`,'Content-Type':'application/json',
   'Idempotency-Key':`order-notification/${job.id}`},body:JSON.stringify({from:mail.from,to:[mail.to],subject:mail.subject,text:mail.text,html:mail.html,
   ...(mail.replyTo?{reply_to:mail.replyTo}:{})})});
  rb=await r.json().catch(()=>({}));
 }catch{await record('retry','resend_unreachable');return respond({error:'Email delivery failed'},502)}
 if(!r.ok){
  await record(resendOutcome(r.status),`resend_${r.status}`);
  // DEV-017: status and Resend's error name only; the response body can echo the recipient address.
  console.error(JSON.stringify({event:'resend_error',status:r.status,name:typeof rb.name==='string'&&/^[a-z_]{1,64}$/.test(rb.name)?rb.name:null}));
  return respond({error:'Email delivery failed'},502);
 }
 await record('sent',null);
 return respond({sent:true,id:rb.id??null,event:job.event});
}
