// renderMessage (src/render.ts): the German texts as the senders build them today, byte for byte; typed variables,
// plural forms, nested entries, HTML escaping; RTL isolation and the German fallback with fixture translations. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {renderMessage,createRenderer}=await load('render.ts');
const {sourceHash}=await load('check.ts');
const {default:de}=await load('catalog/de.ts');
const quiet={onFallback:()=>{}};
const at=(iso,timeZone='Europe/Berlin')=>({at:iso,timeZone});

test('invitation: subject and text exactly as apps/admin/src/worker.ts builds them today',()=>{
 const m=renderMessage('invitation','de',{business:'Köfteman',role:'role.kitchen',link:'https://admin.example.test/#invite=abc',expires:at('2026-10-22T10:00:00Z')});
 assert.equal(m.subject,'Einladung ins Team von Köfteman');
 assert.equal(m.text,'Hallo,\n\nKöfteman lädt dich ein, im Admin-Bereich als Küche mitzuarbeiten.\n\n'
  +'Einladung ansehen und annehmen:\nhttps://admin.example.test/#invite=abc\n\n'
  +'Der Link gilt bis 22. Oktober 2026 um 12:00 Uhr. Hast du mit dieser E-Mail-Adresse schon ein Konto, meldest du dich an; sonst legst du ein Passwort fest.\n'
  +'Du gehörst erst zum Team, wenn du die Einladung annimmst. Wenn du sie nicht erwartest, ignoriere diese E-Mail einfach.\n');
 assert.deepEqual([m.locale,m.lang,m.dir,m.fallback],['de','de','ltr',false]);
 assert.deepEqual(['owner','admin','staff','cashier','kitchen','driver'].map(r=>renderMessage(`role.${r}`,'de').text),['Inhaber','Admin','Service','Kasse','Küche','Fahrer']);
 assert.equal(renderMessage('invitation.business_fallback','de').text,'Restaurant');
});

test('business alarm: subject with plural, lines with signal, count and status, as apps/ordering/src/worker.ts builds them today',()=>{
 const line=(label,count,status)=>({key:'alert.line',vars:{label,count,status}});
 const vars=lines=>({business:'Köfteman',count:lines.length,repeatMinutes:60,time:{key:'alert.time',vars:{time:at('2026-10-31T19:45:00Z')}},lines});
 const one=renderMessage('alert','de',vars([line({key:'alert.signal.orders_unacknowledged',vars:{minutes:20}},1,'alert.status.new')]));
 assert.equal(one.subject,'Hinweis für Köfteman: 1 offener Punkt');
 assert.equal(one.text,'Hallo,\n\ndie Überwachung meldet am 31.10.2026, 20:45 Uhr:\n\n• Bestellungen seit über 20 Min. nicht angenommen: 1 (neu)\n\n'
  +'Details findest du im Admin-Bereich unter Benachrichtigungen.\n\n'
  +'Neue oder gestiegene Punkte werden sofort gemeldet, unveränderte frühestens nach 60 Min. erneut.\n');
 const two=renderMessage('alert','de',vars([line({key:'alert.signal.checkout_stuck',vars:{minutes:1440}},1234,'alert.status.rose'),line('alert.signal.outbox_failed',2,'alert.status.unchanged')]));
 assert.equal(two.subject,'Hinweis für Köfteman: 2 offene Punkte');
 assert.match(two.text,/\n\n• Online-Zahlungen ohne Abschluss seit über 1440 Min\.: 1234 \(gestiegen\)\n• Bestell-E-Mails endgültig fehlgeschlagen \(letzte 24 Std\.\): 2 \(weiterhin\)\n\n/);
 assert.equal(renderMessage('alert.time_utc','de',{time:at('2026-10-31T19:45:00Z','UTC')}).text,'31.10.2026, 19:45 Uhr (UTC)');
 assert.deepEqual(['checkout_needs_review','payment_alerts_open'].map(s=>renderMessage(`alert.signal.${s}`,'de').text),
  ['Zahlungen, die der Abgleich nicht klären konnte (bitte prüfen)','Verspätete Zahlungen oder Zahlungen für stornierte Bestellungen ohne Entscheidung']);
 assert.deepEqual(['outbox_stuck','reconciliation_overdue'].map(s=>renderMessage(`alert.signal.${s}`,'de',{minutes:90}).text),
  ['Bestell-E-Mails seit über 90 Min. nicht zugestellt','Zahlungsabgleich seit über 90 Min. überfällig']);
});

test('payment alarms: subject and text exactly as supabase/functions/order-notifications/notifications.ts built them before the catalog',()=>{
 const late='Die Zahlung für Bestellung Nr. K-1042 wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. '
  +'Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten.';
 const cancelled=renderMessage('payment.cancelled','de',{order:'K-1042'});
 assert.equal(cancelled.subject,'Zahlung für stornierte Bestellung Nr. K-1042 – bitte erstatten');
 assert.equal(cancelled.text,'Für die bereits stornierte Bestellung Nr. K-1042 hat der Zahlungsanbieter eine Zahlung bestätigt. Die Bestellung bleibt storniert. '
  +'Bitte die Zahlung erstatten und im Admin-Bereich als erledigt markieren.');
 const plain=renderMessage('payment.late','de',{order:'K-1042'});
 assert.deepEqual([plain.subject,plain.text],['Zahlung verspätet bestätigt – Bestellung Nr. K-1042 prüfen',late]);
 const discounted=renderMessage('payment.late_discounts','de',{order:'A&B<"\'>',discounts:['Mittagsaktion',{key:'payment.discount_coupon',vars:{code:'DREI',label:'3 € <Gutschein>'}}]});
 assert.equal(discounted.subject,'Zahlung verspätet bestätigt – Bestellung Nr. A&B<"\'> prüfen');
 assert.equal(discounted.text,'Die Zahlung für Bestellung Nr. A&B<"\'> wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. '
  +'Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten. Angewendete Rabatte: Mittagsaktion, Gutschein DREI · 3 € <Gutschein>.');
 assert.equal(discounted.html,'Die Zahlung für Bestellung Nr. A&amp;B&lt;&quot;&#039;&gt; wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. '
  +'Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten. Angewendete Rabatte: Mittagsaktion, Gutschein DREI · 3 € &lt;Gutschein&gt;.');
});

test('HTML escapes the catalog text and every variable; plain text keeps them as they are',()=>{
 const m=renderMessage('invitation','de',{business:'A & B <Grill>',role:'role.owner',link:'https://x.test/?a=1&b=2',expires:at('2026-10-22T10:00:00Z')});
 assert.match(m.text,/^Hallo,\n\nA & B <Grill> lädt dich ein/);
 assert.match(m.html,/^Hallo,\n\nA &amp; B &lt;Grill&gt; lädt dich ein, im Admin-Bereich als Inhaber mitzuarbeiten\.\n\n.*\nhttps:\/\/x\.test\/\?a=1&amp;b=2\n/s);
 assert.equal(m.subject,'Einladung ins Team von A & B <Grill>');
});

test('missing or wrongly typed variables and unknown keys throw instead of sending a broken text',()=>{
 assert.throws(()=>renderMessage('payment.late','de',{}),/variable order is missing/);
 assert.throws(()=>renderMessage('alert.line','de',{label:'alert.signal.outbox_failed',count:'2',status:'alert.status.new'}),/count must be a finite number/);
 assert.throws(()=>renderMessage('alert','de',{business:'K',count:Number.NaN,time:'alert.status.new',lines:[],repeatMinutes:1}),/finite/);
 for(const amount of [{currency:'EUR'},{cents:null,currency:'EUR'},{cents:'100',currency:'EUR'},{cents:Number.NaN,currency:'EUR'}])
  assert.throws(()=>render('pay.amount','de',{amount}),/amount\.cents must be a finite number/,JSON.stringify(amount));
 for(const amount of [{cents:100},{cents:100,currency:''},{cents:100,currency:7}])
  assert.throws(()=>render('pay.amount','de',{amount}),/amount\.currency must be a currency code/,JSON.stringify(amount));
 assert.throws(()=>renderMessage('payment.late','de',{order:{id:1}}),/order must be a string or a finite number/);
 assert.throws(()=>renderMessage('alert.time','de',{time:{at:'2026-10-31T19:45:00Z'}}),/time\.timeZone must be a time zone/);
 for(const bad of [null,undefined,true,'',Number.NaN,Infinity,'not a date',new Date('x'),{}])
  assert.throws(()=>renderMessage('alert.time','de',{time:{at:bad,timeZone:'Europe/Berlin'}}),/time\.at must be a valid date/,String(bad));
 for(const ok of [0,new Date(0),'2026-10-31T19:45:00Z'])assert.doesNotThrow(()=>renderMessage('alert.time','de',{time:{at:ok,timeZone:'UTC'}}));
 assert.throws(()=>renderMessage('nope','de'),/unknown message key: nope/);
 assert.throws(()=>renderMessage('alert.line','de',{label:'nope',count:1,status:'alert.status.new'}),/unknown message key: nope/);
});

test('no preference or German renders German silently; any other language without a catalog falls back to German and says so',()=>{
 const events=[];
 for(const tag of [null,undefined,'','de','de-DE','DE'])assert.equal(renderMessage('role.owner',tag,{},{onFallback:e=>events.push(e)}).fallback,false);
 assert.deepEqual(events,[]);
 const m=renderMessage('payment.late','vi-VN',{order:'K-1'},{onFallback:e=>events.push(e)});
 assert.deepEqual([m.locale,m.dir,m.fallback],['de','ltr',true]);
 assert.equal(m.text,renderMessage('payment.late','de',{order:'K-1'}).text);
 assert.deepEqual(events,[{key:'payment.late',locale:'vi',reason:'unsupported_locale'}]);
 renderMessage('role.owner','x<script>',{},{onFallback:e=>events.push(e)});
 assert.deepEqual(events.at(-1),{key:'role.owner',locale:'invalid',reason:'unsupported_locale'},'a malformed tag is never echoed');
});

test('the default fallback report is one warn line with key, language and reason, never the content',()=>{
 const lines=[],warn=console.warn;
 console.warn=line=>lines.push(JSON.parse(line));
 try{renderMessage('payment.late','tr',{order:'K-SECRET'})}finally{console.warn=warn}
 assert.deepEqual(lines,[{event:'message_fallback',level:'warn',key:'payment.late',locale:'tr',reason:'unsupported_locale'}]);
});

// Fixture translations: Arabic (RTL, six plural forms) and Turkish with gaps.
const source={...de,
 'pay.amount':{text:'Rechnung über {amount} bezahlen?',vars:{amount:'money'}},
 'count.points':{text:{one:'{count} Punkt',other:'{count} Punkte'},vars:{count:'number'},plural:'count'}};
const ar={
 'payment.late':{subject:'تأكيد دفع متأخر – راجع الطلب رقم {order}',text:'تم تأكيد الدفع للطلب رقم {order} بعد أن اعتُبر فاشلاً.',status:'machine',sourceHash:sourceHash(de['payment.late'])},
 'role.owner':{text:'المالك',status:'reviewed',sourceHash:sourceHash(de['role.owner'])},
 'payment.late_discounts':{subject:'تأكيد دفع متأخر – {order}',text:'الخصومات: {discounts}.',status:'machine',sourceHash:sourceHash(de['payment.late_discounts'])},
 'payment.discount_coupon':{text:'قسيمة {code} · {label}',status:'machine',sourceHash:sourceHash(de['payment.discount_coupon'])},
 'pay.amount':{text:'هل تدفع فاتورة بمبلغ {amount}؟',status:'reviewed',sourceHash:sourceHash(source['pay.amount'])},
 'count.points':{text:{zero:'لا نقاط ({count})',one:'نقطة واحدة ({count})',two:'نقطتان ({count})',few:'{count} نقاط',many:'{count} نقطة',other:'{count} من النقاط'},status:'machine',sourceHash:sourceHash(source['count.points'])},
};
const tr={
 'role.owner':{text:'İşletme sahibi',status:'reviewed',sourceHash:sourceHash(de['role.owner'])},
 'count.points':{text:{one:'{count} puan',other:'{count} puan'},status:'machine',sourceHash:sourceHash(source['count.points'])},
};
const render=createRenderer(source,{ar,tr});

test('RTL: Arabic marks lang and dir, isolates every variable with FSI/PDI in text and <bdi> in HTML, Western digits',()=>{
 const m=render('payment.late','ar',{order:'K-1042'},quiet);
 assert.deepEqual([m.locale,m.lang,m.dir,m.fallback],['ar','ar','rtl',false]);
 assert.equal(m.subject,'تأكيد دفع متأخر – راجع الطلب رقم ⁨K-1042⁩');
 assert.equal(m.text,'تم تأكيد الدفع للطلب رقم ⁨K-1042⁩ بعد أن اعتُبر فاشلاً.');
 assert.equal(m.html,'تم تأكيد الدفع للطلب رقم <bdi>K-1042</bdi> بعد أن اعتُبر فاشلاً.');
 assert.equal(render('pay.amount','ar',{amount:{cents:123450,currency:'EUR'}},quiet).text,'هل تدفع فاتورة بمبلغ ⁨‏1,234.50 €⁩؟');
 const list=render('payment.late_discounts','ar',{order:'K-1',discounts:['Lunch <10%>',{key:'payment.discount_coupon',vars:{code:'DREI',label:'3 €'}}]},quiet);
 assert.equal(list.text,'الخصومات: ⁨Lunch <10%>⁩، قسيمة ⁨DREI⁩ · ⁨3 €⁩.');
 assert.equal(list.html,'الخصومات: <bdi>Lunch &lt;10%&gt;</bdi>، قسيمة <bdi>DREI</bdi> · <bdi>3 €</bdi>.');
});

test('plural engine: the form of the language\'s CLDR category, all six for Arabic',()=>{
 assert.deepEqual([0,1,2,3,11,100].map(count=>render('count.points','ar',{count},quiet).text),
  ['لا نقاط (⁨0⁩)','نقطة واحدة (⁨1⁩)','نقطتان (⁨2⁩)','⁨3⁩ نقاط','⁨11⁩ نقطة','⁨100⁩ من النقاط']);
 assert.deepEqual([0,1,2].map(count=>render('count.points','de',{count}).text),['0 Punkte','1 Punkt','2 Punkte']);
});

test('per-key fallback: a key the language lacks is sent in German',()=>{
 const events=[],onFallback=e=>events.push(e);
 assert.equal(render('role.owner','tr-TR',{},{onFallback}).text,'İşletme sahibi');
 const missing=render('payment.late','tr',{order:'K-1'},{onFallback});
 assert.deepEqual([missing.locale,missing.fallback,missing.subject],['de',true,'Zahlung verspätet bestätigt – Bestellung Nr. K-1 prüfen']);
 const pay=render('pay.amount','tr',{amount:{cents:123450,currency:'EUR'}},{onFallback});
 assert.deepEqual([pay.locale,pay.text],['de','Rechnung über 1.234,50 € bezahlen?']);
 // An entry that falls back takes its nested entries along, so no sentence mixes two languages ...
 assert.equal(render('alert.line','ar',{label:'role.owner',count:2,status:'alert.status.new'},{onFallback}).text,'• Inhaber: 2 (neu)');
 // ... while a nested entry the language lacks falls back on its own inside a translated one, isolated as a whole.
 const nested=render('payment.late_discounts','ar',{order:'K-1',discounts:['x',{key:'role.admin'}]},{onFallback});
 assert.equal(nested.text,'الخصومات: ⁨x⁩، ⁨Admin⁩.');
 assert.equal(nested.html,'الخصومات: <bdi>x</bdi>، <bdi>Admin</bdi>.');
 const {['payment.discount_coupon']:_,...arNoCoupon}=ar;
 const coupon=createRenderer(source,{ar:arNoCoupon})('payment.late_discounts','ar',{order:'K-1',discounts:[{key:'payment.discount_coupon',vars:{code:'DREI',label:'3 €'}}]},quiet);
 assert.equal(coupon.text,'الخصومات: ⁨Gutschein DREI · 3 €⁩.');
 assert.equal(coupon.html,'الخصومات: <bdi>Gutschein DREI · 3 €</bdi>.');
 assert.deepEqual(events,[{key:'payment.late',locale:'tr',reason:'missing_key'},{key:'pay.amount',locale:'tr',reason:'missing_key'},
  {key:'alert.line',locale:'ar',reason:'missing_key'},{key:'role.admin',locale:'ar',reason:'missing_key'}]);
});
