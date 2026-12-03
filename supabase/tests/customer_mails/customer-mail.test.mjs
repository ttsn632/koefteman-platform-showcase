// Customer mails v2 (supabase/functions/_shared/customer-mail.ts, docs/ORDER_NOTIFICATIONS.md "Kunden-E-Mails"): the fixed
// HTML skeleton (snapshots light/auto and forced dark), placeholder filling and escaping, the summary block, accent
// palette and the plain text part. Synthetic data only.
// Run: node --test supabase/tests/customer_mails/*.test.mjs   (UPDATE_SNAPSHOTS=1 rewrites the snapshots)
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {loadFunction} from '../load-function.mjs';

const m=await loadFunction('_shared/customer-mail.ts');
const NOW=new Date('2026-11-01T11:00:00Z');
const business=(over={})=>({name:'Grill Zwei GmbH',brandName:'Grill Zwei',currency:'EUR',timezone:'Europe/Berlin',phone:'+49 931 000000',
 email:'hallo@grill.invalid',address:'Hauptstr. 1, 97070 Würzburg',logoUrl:null,...over});
const order=(over={})=>({...m.sampleOrder(NOW),...over});
const CONFIRMATION={key:'order_paid',subject:'Deine Bestellung ist eingegangen – Nr. {{order_number}}',
 body:'Hallo {{customer_name}},\n\nvielen Dank für deine Bestellung bei {{brand_name}}. Deine Zahlung ist eingegangen und deine Bestellung liegt uns vor.\n\nBestellung Nr. {{order_number}}\n{{order_items}}\nGesamt: {{order_total}}\n{{order_vat}}\n\nSobald wir deine Bestellung angenommen haben, bekommst du eine weitere E-Mail.\n\nViele Grüße\n{{brand_name}}'};
const PICKUP={key:'order_ready_pickup',subject:'Deine Bestellung {{bestellnummer}} ist abholbereit',
 body:'Hallo {{vorname}},\n\ndeine Bestellung ist fertig. Du kannst sie ab {{uhrzeit}} Uhr bei {{betrieb}} abholen.\n\nBis gleich!\n{{betrieb}}'};

const SNAP=new URL('./snapshots/',import.meta.url);
function snapshot(name,actual){
 const file=new URL(`${name}.html`,SNAP);
 if(process.env.UPDATE_SNAPSHOTS||!existsSync(file)){mkdirSync(SNAP,{recursive:true});writeFileSync(file,actual);return}
 assert.equal(actual,readFileSync(file,'utf8'),`snapshot ${name} changed (UPDATE_SNAPSHOTS=1 to accept)`);
}

test('snapshot: confirmation as sent (light, with dark-mode rules) and forced dark for the preview',()=>{
 const sent=m.composeCustomerMail({template:CONFIRMATION,order:order(),business:business()});
 snapshot('order-paid-auto',sent.html);
 const dark=m.composeCustomerMail({template:CONFIRMATION,order:order(),business:business(),scheme:'dark'});
 snapshot('order-paid-dark',dark.html);
 assert.match(sent.html,/<meta name="color-scheme" content="light dark">/);
 assert.match(sent.html,/@media \(prefers-color-scheme:dark\)\{\.km-bg\{background:#121212!important\}/,'dark-mode rules for Apple Mail/iOS');
 assert.match(sent.html,/\[data-ogsc\] \.km-text\{color:#fbf1dc!important\}/,'dark-mode rules for Outlook.com');
 assert.match(sent.html,/<body class="km-bg" style="margin:0;padding:0;background:#fbf1dc">/,'light paper inline');
 assert.match(dark.html,/<body class="km-bg" style="margin:0;padding:0;background:#121212">/,'dark inline');
 assert.ok(!dark.html.includes('prefers-color-scheme'),'the forced preview has no media rules');
 assert.ok(!sent.html.includes('fonts.googleapis'),'no web font request from the mail (Inter if installed, then system fonts)');
});

test('snapshot: status mail with the German placeholders, a logo and the copper accent',()=>{
 const r=m.composeCustomerMail({template:{...PICKUP,accent:'kupfer',showSummary:true},order:order(),business:business({logoUrl:'https://grill.invalid/logo.png'})});
 snapshot('ready-pickup-kupfer-logo',r.html);
 assert.equal(r.subject,'Deine Bestellung 48236 ist abholbereit');
 assert.match(r.html,/<img src="https:\/\/grill\.invalid\/logo\.png" alt="Grill Zwei"/);
 assert.match(r.html,/border-top:4px solid #b4530a/,'copper accent on the card');
 assert.match(r.html,/\.km-accent\{color:#f0a35e!important\}/,'lighter copper accent in dark mode');
 assert.match(r.text,/^Hallo Lena,\n\ndeine Bestellung ist fertig\. Du kannst sie ab 12:20 Uhr bei Grill Zwei abholen\./);
 assert.match(r.text,/\n\nBestellung Nr\. 48236\n2× Köfte im Brot – 17,00\s€\n1× Ayran – 2,50\s€\nGesamt: 19,50\s€$/,'summary switched on: order lines at the end of the plain text');
 // The summary block goes before the closing paragraph.
 assert.ok(r.html.indexOf('Deine Bestellung</td>')<r.html.indexOf('Bis gleich!'),'summary before the sign-off');
});

test('placeholders and customer input are escaped; a template cannot add HTML',()=>{
 const evil={key:'order_confirmed',subject:'<img src=x onerror=alert(1)> {{vorname}}',body:'<script>alert(1)</script>\n\n<a href="https://evil.invalid">Klick</a> {{name}}'};
 const r=m.composeCustomerMail({template:evil,order:order({customerName:'<b>Mallory</b> "X"'}),business:business({brandName:'A&B <i>'})});
 for(const bad of ['<script','<img src=x','<a href','<b>Mallory','<i>'])assert.ok(!r.html.includes(bad),`unescaped ${bad}`);
 assert.ok(r.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
 assert.ok(r.html.includes('&lt;b&gt;Mallory&lt;/b&gt; &quot;X&quot;'));
 assert.ok(r.html.includes('A&amp;B &lt;I&gt;'),'wordmark escaped');
 assert.equal(r.subject,'<img src=x onerror=alert(1)> <b>Mallory</b>','the subject header is plain text (one line)');
 assert.ok(r.html.includes('<title>&lt;img src=x onerror=alert(1)&gt; &lt;b&gt;Mallory&lt;/b&gt;</title>'));
 const bad=m.composeCustomerMail({template:PICKUP,order:order(),business:business({logoUrl:'javascript:alert(1)'})});
 assert.ok(!bad.html.includes('javascript:'),'only an https logo is used');
 const header=m.composeCustomerMail({template:{...PICKUP,subject:'Hallo\r\nBcc: x@evil.invalid {{vorname}}'},order:order(),business:business()});
 assert.equal(header.subject,'Hallo Bcc: x@evil.invalid Lena','no header injection through the subject');
});

test('unknown accents fall back to the brand red; the palette is fixed',()=>{
 assert.deepEqual(Object.keys(m.ACCENTS),['rot','indigo','kupfer','wald','tinte']);
 const r=m.composeCustomerMail({template:{...PICKUP,accent:'#00ff00;background:url(x)'},order:order(),business:business()});
 assert.match(r.html,/border-top:4px solid #d92423/);
 assert.ok(!r.html.includes('#00ff00'));
});

test('order number, imprint and the summary are always part of a confirmation, also when the text leaves them out',()=>{
 const r=m.composeCustomerMail({template:{key:'order_placed',subject:'Danke',body:'Danke für deine Bestellung!'},order:order({customerOrderNumber:null}),business:business()});
 assert.match(r.html,/>Bestellung Nr\. folgt nach Zahlung<\/p>/,'unpaid: the number follows after payment');
 assert.ok(!r.html.includes('48236'),'hidden number not shown');
 assert.match(r.html,/Deine Bestellung<\/td>/);
 assert.match(r.html,/enthaltene MwSt\. 7 %: 1,28\s€/);
 assert.match(r.html,/<strong>Grill Zwei<\/strong><br>Hauptstr\. 1, 97070 Würzburg<br>\+49 931 000000 · hallo@grill\.invalid/);
 assert.equal(r.text,'Danke für deine Bestellung!\n\nenthaltene MwSt. 7 %: 1,28 €','plain text as before: the text and the VAT');
});

test('status mails without order lines show no summary unless switched on; order lines in the text become the block',()=>{
 const off=m.composeCustomerMail({template:PICKUP,order:order(),business:business()});
 assert.ok(!off.html.includes('Deine Bestellung</td>'));
 assert.ok(!off.text.includes('Gesamt'));
 const inline=m.composeCustomerMail({template:{key:'delivered',subject:'Geliefert',body:'Hallo {{vorname}},\n\nhier nochmal deine Bestellung:\n{{bestellung}}\nSumme: {{summe}}\n\nGuten Appetit!'},order:order(),business:business()});
 assert.match(inline.html,/hier nochmal deine Bestellung:<\/p><table role="presentation"[^>]*class="km-sum"/,'the lines before stay, the order lines become the block');
 assert.ok(!inline.html.slice(inline.html.indexOf('class="km-card')).includes('Summe: 19,50'),'total line absorbed by the block');
 assert.match(inline.text,/hier nochmal deine Bestellung:\n2× Köfte im Brot – 17,00\s€\n1× Ayran – 2,50\s€\nSumme: 19,50\s€/);
});

test('German placeholders are aliases of the original ones; unknown ones are reported',()=>{
 const v=m.mailValues(order(),business());
 assert.equal(m.fill('{{vorname}}|{{name}}|{{bestellnummer}}|{{uhrzeit}}|{{betrieb}}|{{telefon}}|{{adresse}}',v),'Lena|Lena Beispiel|48236|12:20|Grill Zwei|+49 931 000000|Hauptstr. 1, 97070 Würzburg');
 assert.equal(m.fill('{{summe}} {{ order_total }}',v),'19,50 € 19,50 €');
 assert.deepEqual(m.unknownPlaceholders('{{vorname}} {{kunde}} {{order_items}} {{ <b> }}'),['kunde','<b>']);
 assert.equal(m.withVat('Summe: {{summe}}\nDanke'),'Summe: {{summe}}\n{{order_vat}}\nDanke');
 assert.equal(m.withVat('A {{mwst}}'),'A {{mwst}}');
});

test('logo: Köfteman\'s mail logo is shown in its fixed 220 x 40 box; other logos keep their own width',()=>{
 const logo=url=>m.composeCustomerMail({template:PICKUP,order:order(),business:business({logoUrl:url})}).html;
 assert.deepEqual(m.MAIL_LOGO,{width:220,height:40});
 assert.match(logo('https://koefteman.de/images/logo.svg'),/<img src="https:\/\/koefteman\.de\/images\/logo\.png" alt="Grill Zwei" width="220" height="40" style="display:block;width:220px;height:40px;/);
 for(const [url,src] of [['https://koefteman.invalid/images/logo.svg','https://koefteman.invalid/images/logo.png'],['https://grill.invalid/logo.jpg','https://grill.invalid/logo.jpg']]){
  const html=logo(url);
  assert.ok(html.includes(`<img src="${src}" alt="Grill Zwei" height="40" style="display:block;height:40px;width:auto;max-width:220px;`),`height only ${url}`);
  assert.ok(!new RegExp(`<img src="${src.replace(/[.\/]/g,'\\$&')}"[^>]*width="`).test(html),`no width attribute for unknown proportions ${url}`);
 }
});

test('the Köfteman mail logo (the rendition of logo.svg) is a complete PNG at three times the box',async()=>{
 const {readFileSync}=await import('node:fs');
 const b=readFileSync(new URL('../../../apps/ordering/public/images/logo.png',import.meta.url));
 assert.deepEqual([...b.subarray(0,8)],[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a],'PNG');
 assert.deepEqual([b.readUInt32BE(16),b.readUInt32BE(20)],[m.MAIL_LOGO.width*3,m.MAIL_LOGO.height*3],'660 x 120');
 assert.equal(b.subarray(-8,-4).toString('latin1'),'IEND','complete');
});

test('logo: an SVG address uses the PNG rendition next to it, raster addresses pass through, anything else gets the wordmark',()=>{
 const logo=url=>m.composeCustomerMail({template:PICKUP,order:order(),business:business({logoUrl:url})}).html;
 assert.match(logo('https://koefteman.invalid/images/logo.svg'),/<img src="https:\/\/koefteman\.invalid\/images\/logo\.png" alt="Grill Zwei"/,'svg -> png');
 assert.ok(!logo('https://koefteman.invalid/images/logo.svg').includes('logo.svg'));
 for(const url of ['https://grill.invalid/a/logo.PNG','https://grill.invalid/logo.jpg','https://grill.invalid/logo.jpeg','https://grill.invalid/logo.gif','https://grill.invalid/logo.webp?v=2'])
  assert.ok(logo(url).includes(`<img src="${url}"`),`raster passthrough ${url}`);
 for(const url of ['https://grill.invalid/logo','https://grill.invalid/logo.html','https://grill.invalid/logo.svg.exe','http://grill.invalid/logo.png']){
  const html=logo(url);
  assert.ok(!html.includes('<img'),`no image for ${url}`);
  assert.match(html,/>GRILL ZWEI<\/td>/,`wordmark for ${url}`);
 }
});

test('a sentence with an order placeholder stays in the HTML; the block goes where the order lines are',()=>{
 const body='Hallo {{vorname}},\n\nBitte halte {{summe}} passend bar bereit.\nWir freuen uns auf dich.\n\nBestellung:\n{{bestellung}}\nGesamt: {{summe}}\nMwSt.: {{mwst}}\n\nViele Grüße\n{{betrieb}}';
 const r=m.composeCustomerMail({template:{key:'order_placed',subject:'Danke',body},order:order(),business:business()});
 const html=r.html.slice(r.html.indexOf('class="km-card'));
 assert.match(html,/Bitte halte 19,50\s€ passend bar bereit\.<br>Wir freuen uns auf dich\.<\/p>/,'the sentence stays in its paragraph with the total filled in');
 assert.match(html,/>Bestellung:<\/p><table role="presentation"[^>]*class="km-sum"/,'the block directly under its label, where the order lines are');
 assert.ok(html.indexOf('Deine Bestellung</td>')<html.indexOf('Viele Grüße'));
 assert.equal(html.split('Deine Bestellung</td>').length,2,'one summary block');
 assert.ok(!html.includes('Gesamt: 19,50')&&!html.includes('MwSt.: '),'later bare label lines are absorbed by the block');
 assert.match(r.text,/Bitte halte 19,50\s€ passend bar bereit\./);
});

test('no bare order lines: the block follows the paragraph of the first sentence with an order placeholder',()=>{
 const body='Hallo {{vorname}},\n\nBitte halte {{summe}} passend bar bereit.\nBis gleich.\n\nViele Grüße\n{{betrieb}}';
 const r=m.composeCustomerMail({template:{key:'order_placed',subject:'Danke',body},order:order(),business:business()});
 assert.match(r.html,/Bis gleich\.<\/p><table role="presentation"[^>]*class="km-sum"/);
 assert.ok(r.html.indexOf('Deine Bestellung</td>')<r.html.indexOf('Viele Grüße'));
});

test('a confirmation text without order lines and without a total line gets the block before the closing paragraph',()=>{
 const body='Hallo {{vorname}},\n\nvielen Dank für deine Bestellung bei {{betrieb}}.\n\nViele Grüße\n{{betrieb}}';
 const r=m.composeCustomerMail({template:{key:'order_paid',subject:'Danke',body},order:order(),business:business()});
 assert.match(r.html,/vielen Dank für deine Bestellung bei Grill Zwei\.<\/p><table role="presentation"[^>]*class="km-sum"/);
 assert.match(r.html,/<\/table><p class="km-text"[^>]*>Viele Grüße<br>Grill Zwei<\/p><\/td>/,'the sign-off stays last');
 assert.match(r.text,/Viele Grüße\nGrill Zwei\n\nenthaltene MwSt\. 7\s%/,'the plain text still gets the VAT lines');
});
