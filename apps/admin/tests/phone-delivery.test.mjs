// Lieferung am Telefon (owner, 28.11.2026; migration 202611281601, docs/THEKE.md "Lieferung am Telefon"): the Theke's
// "Telefon · später" takes a delivery with the address; the shop's quote (quote_cart_v1) gives delivery area, minimum order
// and fee, the order RPC gets the address and the total with the fee, and the kitchen ticket of the phone delivery prints
// the Fahrer-Bon. Pure models plus the Theke on the kitchen host in jsdom with a Supabase stub; no network, no real order
// and no real print.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';
import {mountKitchen} from './mount-kitchen.mjs';

const C=await loadModule('../src/counterModel.ts');
const M=await loadModule('../src/orderModel.ts');
const D=await loadModule('../src/orderDisplay.ts');
const P=await loadModule('../src/thekePrint.ts');
const S=await loadModule('../src/serverDirectPrint.ts');
const E=await loadModule('../../../packages/documents/src/eposPrint.ts');
const {act}=createRequire(new URL('../package.json',import.meta.url))('react');

const ADDRESS={street:'Teststraße 1',postalCode:'10115',city:'Teststadt'};

test('order type: only a phone order ("Telefon · später") is delivered',()=>{
 assert.equal(C.counterOrderType('later','delivery'),'delivery');
 assert.equal(C.counterOrderType('now','delivery'),'pickup');
 assert.equal(C.counterOrderType('later','pickup'),'pickup');
 assert.equal(C.addressComplete(ADDRESS),true);
 for(const key of ['street','postalCode','city'])assert.equal(C.addressComplete({...ADDRESS,[key]:'  '}),false,key);
});

test('order context: the address in the shop\'s shape and the total with the fee; pickup as before',()=>{
 assert.deepEqual(C.counterContext('delivery',{street:' Teststraße 1 ',postalCode:' 10115',city:'Teststadt '},1950),
  {orderType:'delivery',expectedTotalCents:1950,deliveryAddress:{address_line1:'Teststraße 1',postal_code:'10115',city:'Teststadt'}});
 assert.deepEqual(C.counterContext('pickup',ADDRESS,1700),{orderType:'pickup',expectedTotalCents:1700});
});

test('delivery quote: fee and minimum of the zone, or why the shop does not deliver',()=>{
 const ok=C.parseDeliveryQuote({ok:true,lines:[],subtotalCents:1700,deliveryFeeCents:250,delivery:{zoneName:'Mitte',feeCents:250,minimumOrderCents:1500}});
 assert.deepEqual(ok,{ok:true,feeCents:250,minimumOrderCents:1500,zoneName:'Mitte'});
 assert.equal(C.deliveryQuoteText(ok),'Liefergebiet Mitte: Liefergebühr 2,50 € · Mindestbestellwert 15,00 €');
 const min=C.parseDeliveryQuote({ok:false,error:{code:'delivery_minimum_not_reached',missingCents:650},delivery:{feeCents:250,minimumOrderCents:1500}});
 assert.deepEqual(min,{ok:false,reason:'minimum',missingCents:650,minimumOrderCents:1500});
 assert.equal(C.deliveryQuoteText(min),'Mindestbestellwert 15,00 € – es fehlen noch 6,50 €.');
 assert.equal(C.parseDeliveryQuote({ok:false,error:{code:'delivery_outside_area'}}).reason,'outside');
 assert.equal(C.parseDeliveryQuote({ok:false,error:{code:'delivery_unavailable'}}).reason,'unavailable');
 assert.equal(C.deliveryQuoteText({ok:false,reason:'unavailable',missingCents:null,minimumOrderCents:null}),C.DELIVERY_OFF_TEXT);
 assert.equal(C.parseDeliveryQuote({ok:false,error:{code:'product_unavailable'}}).reason,'other');
 for(const raw of [null,{},{ok:true},{code:'rate_limited'}])assert.equal(C.parseDeliveryQuote(raw),null,JSON.stringify(raw));
});

test('order RPC refusals in German: the shop\'s delivery messages and the desk\'s hints; anything else stays as it was',()=>{
 assert.equal(C.counterDeliveryError({message:'Delivery is currently unavailable'}),C.DELIVERY_OFF_TEXT);
 assert.match(C.counterDeliveryError({message:'Delivery address is outside the delivery area'}),/außerhalb des Liefergebiets/);
 assert.match(C.counterDeliveryError({message:'Minimum order value for delivery is not reached'}),/Mindestbestellwert/);
 assert.match(C.counterDeliveryError({message:'x',hint:'delivery_phone_required'}),/Telefonnummer/);
 assert.match(C.counterDeliveryError({message:'x',hint:'delivery_address_required'}),/Straße, PLZ und Ort/);
 assert.match(C.counterDeliveryError({message:'x',hint:'delivery_needs_products'}),/Sortiment/);
 assert.equal(C.counterDeliveryError({message:'Cart is empty'}),null);
});

const phoneDelivery={order_number:48250,order_type:'delivery',channel:'phone',payment_method:'cash',payment_status:'pending',notes:'bitte klingeln',
 customer_name:'Frau Test',customer_phone:'0170 0000000',delivery_address:{address_line1:'Teststraße 1',postal_code:'10115',city:'Teststadt'},total_cents:1950,
 order_items:[{id:'i1',order_id:'o1',product_name:'Köfte im Brot',quantity:2,options:[],line_total_cents:1700,preparation_note:null}]};

test('Fahrer-Bon: only a phone delivery, with name, address, phone and what to collect at the door',()=>{
 assert.deepEqual(M.driverTicket(phoneDelivery),{name:'Frau Test',phone:'0170 0000000',address:['Teststraße 1','10115 Teststadt'],payment:'Bar kassieren: 19,50 €'});
 assert.equal(M.driverTicket({...phoneDelivery,payment_method:'card'}).payment,'Karte an der Tür: 19,50 €');
 assert.equal(M.driverTicket({...phoneDelivery,payment_status:'paid'}).payment,'Bezahlt');
 assert.equal(M.driverTicket({...phoneDelivery,channel:'online'}),null,'online delivery');
 assert.equal(M.driverTicket({...phoneDelivery,order_type:'pickup'}),null,'phone pickup');
 // The orders list keeps naming every phone order "Telefon"; the kitchen badge says it is delivered.
 assert.equal(M.typeLabel(phoneDelivery),'Telefon');
 assert.equal(D.kitchenChannelLabel(phoneDelivery),'Telefon · Lieferung · unbezahlt');
 assert.equal(D.kitchenChannelLabel({...phoneDelivery,payment_status:'paid'}),'Telefon · Lieferung');
 assert.equal(D.kitchenChannelLabel({...phoneDelivery,order_type:'pickup'}),'Telefon · unbezahlt');
 assert.equal(D.kitchenChannelLabel({...phoneDelivery,channel:'online'}),'Lieferung');
});

test('kitchen ticket (PassPRNT): a phone delivery carries the Fahrer-Bon; an online delivery and a phone pickup do not',()=>{
 const html=P.buildKitchenTicketHtml(phoneDelivery);
 for(const text of ['Fahrer-Bon – Lieferung','Frau Test','Teststraße 1','10115 Teststadt','Tel. 0170 0000000','Bar kassieren: 19,50 €'])
  assert.ok(html.includes(text),text);
 for(const order of [{...phoneDelivery,channel:'online'},{...phoneDelivery,order_type:'pickup',delivery_address:null}]){
  const plain=P.buildKitchenTicketHtml(order);
  for(const text of ['Fahrer-Bon','Teststraße','kassieren'])assert.ok(!plain.includes(text),`${order.channel}/${order.order_type}: ${text}`);
 }
});

test('kitchen ticket (network printer): the claimed context\'s Fahrer-Bon prints; without it the ticket is unchanged',()=>{
 const order={order_number:48250,order_type:'delivery',channel:'phone',payment_method:'cash',notes:null,created_at:'2026-11-28T17:00:00.000Z'};
 const items=[{product_name:'Köfte im Brot',quantity:2,options:[],preparation_note:null}];
 const delivery={customer_name:'Frau Test',customer_phone:'0170 0000000',delivery_address:phoneDelivery.delivery_address,total_cents:1950,payment_status:'pending'};
 const ticket=S.kitchenTicket({order:{...order,delivery},items});
 assert.deepEqual(ticket.delivery,{name:'Frau Test',phone:'0170 0000000',address:['Teststraße 1','10115 Teststadt'],payment:'Bar kassieren: 19,50 €'});
 const epos=E.buildKitchenTicketEpos(ticket,80);
 for(const text of ['Fahrer-Bon - Lieferung','Teststraße 1','10115 Teststadt','Tel. 0170 0000000','Bar kassieren: 19,50 EUR'])assert.ok(epos.includes(text),text);
 assert.ok(!epos.includes('€'),'euro sign on the network printer');
 const plain=S.kitchenTicket({order:{...order,channel:'online'},items});
 assert.equal(plain.delivery,null);
 assert.ok(!E.buildKitchenTicketEpos(plain,80).includes('Fahrer-Bon'));
});

// The Theke on the kitchen host with a stub: delivery on, zone "Mitte" (10115) with 2,50 € fee and 15,00 € minimum.
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const PRODUCTS=[{id:'prod-1',category_id:'cat-1',name:'Köfte im Brot',description:null,price_cents:850,selling_price_gross_cents:850,image_url:null,
 image_square_path:null,is_available:true,is_sold_out:false,coming_soon:false,available_from:null,archived_at:null,sort_order:1,tax_rate:7,deposit_cents:0}];
function stub(deliveryOn,{failQuotes=0}={}){
 const calls=[];let failing=failQuotes;
 const placed={id:'99999999-9999-4999-8999-999999999999',...phoneDelivery};
 const single={tenant_users:[{tenant_id:TENANT}],tenants:{name:'Köfteman'},tenant_delivery_settings:{is_enabled:deliveryOn},orders:placed};
 const lists={tenant_users:[{tenant_id:TENANT}],categories:[{id:'cat-1',name:'Köfte',slug:'koefte',sort_order:1}],products:PRODUCTS,orders:[],order_items:placed.order_items};
 const db={
  auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
   onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
   async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
  from(table){const q={};let byId=false;for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
   q.in=(column)=>{byId=byId||column==='id';return q};
   q.maybeSingle=async()=>({data:single[table]??null,error:null});q.single=q.maybeSingle;
   // the placed order read back by its id (the Fahrer-Bon, through list_orders_v1); the board's list stays empty
   q.then=(resolve,reject)=>Promise.resolve({data:table==='orders'&&byId?[placed]:lists[table]??[],error:null}).then(resolve,reject);return q},
  async rpc(name,args){calls.push({name,args});
   if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
   if(name==='get_product_options_v1')return {data:{groups:[],items:[]},error:null};
   if(name==='quote_cart_v1'){
    if(failing>0){failing--;return {data:null,error:{message:'network'}}}
    if(!deliveryOn)return {data:{ok:false,lines:[],subtotalCents:0,error:{code:'delivery_unavailable'}},error:null};
    if(args.p_context.postalCode!=='10115')return {data:{ok:false,lines:[],subtotalCents:0,error:{code:'delivery_outside_area'}},error:null};
    const sub=args.p_items.reduce((s,i)=>s+850*i.quantity,0);
    const delivery={zoneName:'Mitte',feeCents:250,minimumOrderCents:1500};
    return {data:sub<1500?{ok:false,lines:[],subtotalCents:sub,delivery,error:{code:'delivery_minimum_not_reached',missingCents:1500-sub}}
     :{ok:true,lines:[],subtotalCents:sub,deliveryFeeCents:250,delivery,totalCents:sub+250},error:null}}
   if(name==='create_counter_order_v1')return {data:{orderId:placed.id,orderNumber:48250,totalCents:args.p_context.expectedTotalCents},error:null};
   // The kitchen network printer printed the ticket (no PassPRNT in the test).
   if(name==='request_order_print_v1')return {data:{status:'printed',queued:false,job:{id:'job-1',status:'printed',fallbackAt:null}},error:null};
   return {data:null,error:null}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
 };
 return {db,calls};
}
const api=path=>path==='/api/sumup/theke-status'?new Response(JSON.stringify({readerReady:false}),{status:200,headers:{'content-type':'application/json'}}):undefined;
const field=(p,label)=>p.$$('label.theke-field').find(l=>l.querySelector('span')?.textContent===label)?.querySelector('input');
async function type(p,input,value){
 assert.ok(input,'input to type into');
 const setter=Object.getOwnPropertyDescriptor(p.win.HTMLInputElement.prototype,'value').set;
 await act(async()=>{setter.call(input,value);input.dispatchEvent(new p.win.Event('input',{bubbles:true}))});
 await p.wait(0);
}
const radio=(p,text)=>p.$$('[role="radio"]').find(b=>b.textContent.trim()===text);
const payButtons=p=>p.$$('.theke-pay-btn').filter(b=>!b.classList.contains('theke-sheet-go'));

test('Theke: a phone delivery checks area and minimum with the shop quote, books with the address and the fee, prints the Fahrer-Bon',async()=>{
 const {db,calls}=stub(true);
 const p=await mountKitchen({db,hash:'#theke',api});
 try{
  await p.click(radio(p,'Telefon · später'));
  await p.click(radio(p,'Lieferung'));
  const tile=p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot'));
  await p.click(tile);
  assert.ok(payButtons(p).every(b=>b.disabled),'pay buttons enabled without an address');
  await type(p,field(p,'Straße & Nr.'),'Teststraße 1');
  await type(p,field(p,'Ort'),'Teststadt');
  await type(p,field(p,'Telefon'),'0170 0000000');
  await type(p,field(p,'PLZ'),'99999');
  await p.wait(400);
  assert.ok(p.main().textContent.includes('An diese PLZ liefern wir nicht'),'outside the area not shown');
  assert.ok(payButtons(p).every(b=>b.disabled),'pay buttons enabled outside the area');
  await type(p,field(p,'PLZ'),'10115');
  await p.wait(400);
  assert.ok(p.main().textContent.includes('es fehlen noch 6,50 €'),'minimum not shown');
  assert.ok(payButtons(p).every(b=>b.disabled),'pay buttons enabled below the minimum');
  await p.click(tile);
  await p.wait(400);
  const text=p.main().textContent;
  assert.ok(text.includes('Liefergebühr 2,50 €'),'fee not shown');
  assert.ok(p.main().querySelector('.theke-total strong').textContent.includes('19,50'),'total without the fee');
  assert.ok(payButtons(p).every(b=>!b.disabled),'pay buttons still disabled');
  await p.click(payButtons(p).find(b=>b.textContent.includes('Bar')));
  const sale=calls.find(c=>c.name==='create_counter_order_v1');
  assert.ok(sale,'the delivery was not booked');
  assert.equal(sale.args.p_channel,'phone');
  assert.equal(sale.args.p_payment_method,'cash');
  assert.equal(sale.args.p_mark_paid,false);
  assert.equal(sale.args.p_customer_phone,'0170 0000000');
  assert.deepEqual(sale.args.p_context,{orderType:'delivery',expectedTotalCents:1950,
   deliveryAddress:{address_line1:'Teststraße 1',postal_code:'10115',city:'Teststadt'}});
  // Every quote asked the shop's delivery rules for this cart; none came from the Theke itself.
  assert.ok(calls.filter(c=>c.name==='quote_cart_v1').every(c=>c.args.p_tenant_id===TENANT&&c.args.p_context.orderType==='delivery'));
  await p.wait(0);
  const print=calls.find(c=>c.name==='request_order_print_v1');
  assert.ok(print,'no Fahrer-Bon print');
  assert.equal(print.args.p_kind,'kitchen');
  assert.equal(print.args.p_order_id,'99999999-9999-4999-8999-999999999999');
  assert.ok(p.main().textContent.includes('Fahrer-Bon gedruckt'),'print status not shown');
  // The next phone order starts as a pickup again, with empty address fields.
  assert.equal(radio(p,'Abholung').getAttribute('aria-checked'),'true');
  assert.equal(field(p,'PLZ'),undefined);
 }finally{await p.done()}
});

test('Theke: while delivery is switched off for the tenant, a phone delivery cannot be booked; pickup by phone still can',async()=>{
 const {db,calls}=stub(false);
 const p=await mountKitchen({db,hash:'#theke',api});
 try{
  await p.click(radio(p,'Telefon · später'));
  await p.click(radio(p,'Lieferung'));
  await p.click(p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot')));
  assert.ok(p.main().textContent.includes(C.DELIVERY_OFF_TEXT),'off note not shown');
  assert.ok(payButtons(p).every(b=>b.disabled),'pay buttons enabled while delivery is off');
  await p.click(radio(p,'Abholung'));
  assert.ok(payButtons(p).every(b=>!b.disabled),'pickup blocked');
  await p.click(payButtons(p).find(b=>b.textContent.includes('Bar')));
  const sale=calls.find(c=>c.name==='create_counter_order_v1');
  assert.deepEqual(sale.args.p_context,{orderType:'pickup',expectedTotalCents:850});
  assert.ok(!calls.some(c=>c.name==='request_order_print_v1'),'a pickup phone order printed at the Theke');
 }finally{await p.done()}
});

test('Theke: a delivery quote that failed can be asked again, and then Bar/Karte open',async()=>{
 const {db,calls}=stub(true,{failQuotes:1});
 const p=await mountKitchen({db,hash:'#theke',api});
 try{
  await p.click(radio(p,'Telefon · später'));
  await p.click(radio(p,'Lieferung'));
  const tile=p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot'));
  await p.click(tile);
  await p.click(tile);
  await type(p,field(p,'Straße & Nr.'),'Teststraße 1');
  await type(p,field(p,'Ort'),'Teststadt');
  await type(p,field(p,'Telefon'),'0170 0000000');
  await type(p,field(p,'PLZ'),'10115');
  await p.wait(400);
  const retry=()=>p.$$('.theke-delivery-note button').find(b=>b.textContent.trim()==='Erneut prüfen');
  assert.ok(retry(),'no retry after a failed quote');
  assert.ok(payButtons(p).every(b=>b.disabled),'pay buttons enabled without a quote');
  const asked=calls.filter(c=>c.name==='quote_cart_v1').length;
  await p.click(retry());
  await p.wait(400);
  assert.equal(calls.filter(c=>c.name==='quote_cart_v1').length,asked+1,'the quote was not asked again');
  assert.ok(p.main().textContent.includes('Liefergebühr 2,50 €'),'fee not shown after the retry');
  assert.equal(retry(),undefined,'retry still shown');
  assert.ok(payButtons(p).every(b=>!b.disabled),'pay buttons still disabled after the retry');
 }finally{await p.done()}
});
