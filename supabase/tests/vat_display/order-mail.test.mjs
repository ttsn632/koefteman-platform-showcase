// VAT in the order confirmation e-mail (supabase/functions/order-notifications/notifications.ts, docs/MWST_AUSWEIS.md):
// {{order_vat}} lists the VAT per rate, the confirmations always carry it, other mails only where the text asks.
// Run: node --test supabase/tests/vat_display/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFunction} from '../load-function.mjs';

const fn=await loadFunction('order-notifications/notifications.ts');

const VAT={rates:[{rate:7,grossCents:1795,netCents:1678,vatCents:117},{rate:19,grossCents:505,netCents:424,vatCents:81}],grossCents:2300,netCents:2102,vatCents:198};
const DEFAULT_BODY='Hallo {{customer_name}},\n\nBestellung Nr. {{order_number}}\n{{order_items}}\nGesamt: {{order_total}}\n{{order_vat}}\n\nViele Grüße\n{{brand_name}}';
function payload({event='order_placed',body=DEFAULT_BODY,vatBreakdown=VAT,discounts,totalCents=2300}={}){
 return {event,template:{key:event,subject:'Bestellung Nr. {{order_number}}',body,enabled:true},
  order:{id:'o-1',orderNumber:'48213',customerOrderNumber:'48213',customerName:'Ada',customerEmail:'ada@example.invalid',orderType:'delivery',
   paymentMethod:'cash',totalCents,deliveryFeeCents:250,discounts,vatBreakdown,estimatedReadyAt:null,
   items:[{name:'Köfte im Brot',quantity:2,lineTotalCents:1800},{name:'Cola',quantity:1,lineTotalCents:250}]},
  tenant:{name:'Grill',currency:'EUR',timezone:'Europe/Berlin',phone:null,email:null,address:null},
  email:{senderName:null,senderEmail:'bestellung@grill.invalid',replyToEmail:null,brandName:'Grill',restaurantEmail:null,
   emailDomain:'grill.invalid',domainStatus:'verified',ordersLocalPart:null}};
}
const text=p=>{const r=fn.renderCustomerMail(p);assert.equal(r.ok,true,JSON.stringify(r));return r.mail.text;};

test('the default confirmation lists the VAT per rate under the total',()=>{
 assert.match(text(payload()),/Gesamt: 23,00\s€\nenthaltene MwSt\. 7 %: 1,17\s€\nenthaltene MwSt\. 19 %: 0,81\s€\n\nViele Grüße/);
 assert.match(text(payload({event:'order_paid'})),/enthaltene MwSt\. 19 %: 0,81\s€/);
});

test('a tenant confirmation text without {{order_vat}} gets it under its total line, or at the end',()=>{
 assert.match(text(payload({body:'Danke!\nSumme: {{order_total}} (bar)\nBis gleich'})),/Summe: 23,00\s€ \(bar\)\nenthaltene MwSt\. 7 %: 1,17\s€\nenthaltene MwSt\. 19 %: 0,81\s€\nBis gleich$/);
 assert.match(text(payload({event:'order_paid',body:'Danke für deine Bestellung.'})),/^Danke für deine Bestellung\.\n\nenthaltene MwSt\. 7 %: 1,17\s€\nenthaltene MwSt\. 19 %: 0,81\s€$/);
 assert.equal(text(payload({body:'A {{order_vat}} B'})).match(/enthaltene MwSt\. 7/g).length,1,'listed twice');
});

test('without a known breakdown the mail says the prices include VAT; other mails only show it where the text asks',()=>{
 assert.match(text(payload({vatBreakdown:null})),/Gesamt: 23,00\s€\nAlle Preise inkl\. MwSt\.\n/);
 assert.equal(text(payload({event:'order_confirmed',body:'Angenommen.'})),'Angenommen.');
 assert.match(text(payload({event:'delivered',body:'Geliefert. {{order_vat}}'})),/^Geliefert\. enthaltene MwSt\. 7 %: 1,17\s€\nenthaltene MwSt\. 19 %: 0,81\s€$/);
 assert.match(fn.renderCustomerMail(payload()).mail.html,/enthaltene MwSt\. 7 %: 1,17\s€<br>enthaltene MwSt\. 19 %: 0,81\s€/);
});

test('decimal rates in German format',()=>{
 assert.equal(fn.vatText({rates:[{rate:5.5,grossCents:1055,netCents:1000,vatCents:55}],grossCents:1055,netCents:1000,vatCents:55},'EUR'),'enthaltene MwSt. 5,5 %: 0,55 €');
});

test('the delivery fee and each applied promotion or coupon are lines under the items, so they add up to the total',()=>{
 const mail=text(payload({totalCents:1750,discounts:[{label:'Gratis-Lieferung',code:null,discountCents:250},{label:'3 € Gutschein',code:'DREI',discountCents:300}]}));
 assert.match(mail,/Cola – 2,50\s€\nLiefergebühr – 2,50\s€\nGratis-Lieferung – −2,50\s€\nGutschein DREI · 3 € Gutschein – −3,00\s€\nGesamt: 17,50\s€/);
 const plain=text(payload());
 assert.match(plain,/Cola – 2,50\s€\nLiefergebühr – 2,50\s€\nGesamt: 23,00\s€/);
 assert.doesNotMatch(plain,/−/,'no discount, no line');
});

test('the late-payment alert to the restaurant names the applied coupon and promotions',()=>{
 const p=payload({event:'payment_late_confirmed',totalCents:1750,discounts:[{label:'Gratis-Lieferung',code:null,discountCents:250},{label:'3 € Gutschein',code:'DREI',discountCents:300}]});
 p.email.restaurantEmail='kueche@grill.invalid';
 const r=fn.renderRestaurantMail(p);
 assert.equal(r.ok,true,JSON.stringify(r));
 assert.match(r.mail.text,/zubereiten oder erstatten\. Angewendete Rabatte: Gratis-Lieferung, Gutschein DREI · 3 € Gutschein\.$/);
 const none=fn.renderRestaurantMail({...payload({event:'payment_late_confirmed'}),email:{...p.email}});
 assert.match(none.mail.text,/zubereiten oder erstatten\.$/);
});

// Pfand (docs/PFAND.md, migration 202611032301): the e-mail payload names the order's deposit; it is its own line above
// the total, like the delivery fee.
test('the Pfand of an order is its own line above the total',()=>{
 const p=payload({totalCents:2350});p.order.depositCents=50;
 assert.match(text(p),/Liefergebühr – 2,50\s€\nPfand – 0,50\s€\nGesamt: 23,50\s€/);
 assert.doesNotMatch(text(payload()),/Pfand/,'no deposit, no line');
});
