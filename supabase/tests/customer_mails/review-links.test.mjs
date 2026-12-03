// Bewertung & Social Media (docs/ORDER_NOTIFICATIONS.md, migration 202611131301): the block "Hat's geschmeckt?" with the
// Google review button and the profile links, only in the last mail of an order ("Geliefert", "Abholbereit"), only
// with https addresses, escaped, and left out entirely without any address. Synthetic data only.
// Run: node --test supabase/tests/customer_mails/*.test.mjs   (UPDATE_SNAPSHOTS=1 rewrites the snapshots)
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {loadFunction} from '../load-function.mjs';

const m=await loadFunction('_shared/customer-mail.ts');
const fn=await loadFunction('order-notifications/notifications.ts');
const NOW=new Date('2026-11-01T11:00:00Z');
const LINKS={googleReview:'https://g.page/r/grill-zwei/review',googleProfile:'https://maps.app.goo.gl/grillzwei',
 instagram:'https://www.instagram.com/grillzwei/',tiktok:'https://www.tiktok.com/@grillzwei'};
const business=(links=LINKS)=>({name:'Grill Zwei GmbH',brandName:'Grill Zwei',currency:'EUR',timezone:'Europe/Berlin',phone:'+49 931 000000',
 email:'hallo@grill.invalid',address:'Hauptstr. 1, 97070 Würzburg',logoUrl:null,links});
const order=()=>m.sampleOrder(NOW);
const tpl=key=>({key,subject:`Betreff ${key}`,body:`Hallo {{vorname}},\n\nText ${key}.\n\nViele Grüße\n{{betrieb}}`});
const mail=(key,links=LINKS,scheme)=>m.composeCustomerMail({template:tpl(key),order:order(),business:{...business(),links},scheme});
const KEYS=['order_placed','order_paid','order_confirmed','preparation_started','order_ready_pickup','order_ready_delivery','delivery_started','delivered'];

const SNAP=new URL('./snapshots/',import.meta.url);
function snapshot(name,actual){
 const file=new URL(`${name}.html`,SNAP);
 if(process.env.UPDATE_SNAPSHOTS||!existsSync(file)){mkdirSync(SNAP,{recursive:true});writeFileSync(file,actual);return}
 assert.equal(actual,readFileSync(file,'utf8'),`snapshot ${name} changed (UPDATE_SNAPSHOTS=1 to accept)`);
}

test('the block is only in the last mail of an order: Geliefert and Abholbereit',()=>{
 assert.deepEqual(m.REVIEW_MAILS,['delivered','order_ready_pickup']);
 for(const key of KEYS){
  const r=mail(key),last=m.REVIEW_MAILS.includes(key);
  assert.equal(r.html.includes('Hat’s geschmeckt?'),last,`${key} html`);
  assert.equal(r.html.includes('km-review'),last,`${key}: no review styles in other mails`);
  assert.equal(r.text.includes('Hat’s geschmeckt?'),last,`${key} text`);
  assert.equal(r.html.includes('https://g.page/r/grill-zwei/review'),last,`${key} review link`);
 }
});

test('snapshot: Geliefert with all links, as sent and forced dark',()=>{
 const sent=mail('delivered');
 snapshot('delivered-review-auto',sent.html);
 const dark=mail('delivered',LINKS,'dark');
 snapshot('delivered-review-dark',dark.html);
 assert.match(sent.html,/<h2 class="km-review-title" style="[^"]*font-family:Anton,Impact,[^"]*color:#d92423">Hat’s geschmeckt\?<\/h2>/,'Anton with fallbacks, brand red');
 assert.match(sent.html,/class="km-review" style="[^"]*background:#fbf1dc;border:2px solid #443284/,'beige box, purple frame');
 assert.match(sent.html,/<td align="center" bgcolor="#d92423" class="km-review-btn"[^>]*><a href="https:\/\/g\.page\/r\/grill-zwei\/review"/,'bulletproof button');
 assert.match(sent.html,/<!--\[if mso\]><i style="mso-font-width:150%;mso-text-raise:21pt" hidden>/,'Outlook padding');
 assert.match(sent.html,/\.km-review\{background:#26241f!important;border-color:#b7a9f0!important\}/,'dark-mode rules');
 assert.match(dark.html,/class="km-review" style="[^"]*background:#26241f;border:2px solid #b7a9f0/,'forced dark');
 assert.ok(!sent.html.includes('fonts.googleapis'),'no web font');
 // The block closes the card, after the tenant's text.
 assert.ok(sent.html.indexOf('Viele Grüße')<sent.html.indexOf('Hat’s geschmeckt?'));
 const links=[...sent.html.matchAll(/class="km-review-link"[^>]*>([^<]+)<\/span><\/a>/g)].map(x=>x[1]);
 assert.deepEqual(links,['Google-Profil','Instagram','TikTok']);
 assert.equal(sent.text.split('\n\n').at(-1),['Hat’s geschmeckt?','Dann freuen wir uns riesig über deine Bewertung auf Google. Das dauert nur eine Minute und hilft uns sehr.',
  'Auf Google bewerten: https://g.page/r/grill-zwei/review','Google-Profil: https://maps.app.goo.gl/grillzwei',
  'Instagram: https://www.instagram.com/grillzwei/','TikTok: https://www.tiktok.com/@grillzwei'].join('\n'));
});

test('each profile link carries its brand icon: hosted PNG, 32 px, alt text; no SVG or data URI',()=>{
 assert.equal(m.MAIL_ICON_BASE,'https://koefteman.de/images/mail/');
 const r=mail('delivered');
 const imgs=[...r.html.matchAll(/<a href="([^"]+)"[^>]*><img src="([^"]+)" width="32" height="32" alt="([^"]+)"/g)].map(x=>x.slice(1));
 assert.deepEqual(imgs,[['https://maps.app.goo.gl/grillzwei','https://koefteman.de/images/mail/google.png','Google'],
  ['https://www.instagram.com/grillzwei/','https://koefteman.de/images/mail/instagram.png','Instagram'],
  ['https://www.tiktok.com/@grillzwei','https://koefteman.de/images/mail/tiktok.png','TikTok']]);
 assert.ok(!/\.svg|data:image/.test(r.html),'mail-safe images only');
 const onlyTiktok=mail('order_ready_pickup',{tiktok:'https://www.tiktok.com/@grillzwei'});
 assert.deepEqual([...onlyTiktok.html.matchAll(/<img src="([^"]+\/images\/mail\/[^"]+)"/g)].map(x=>x[1]),['https://koefteman.de/images/mail/tiktok.png'],'icons only for set links');
 assert.ok(!mail('delivered',{googleReview:'https://g.page/r/x/review'}).html.includes('/images/mail/'),'no icons without profile links');
});

test('the icon files the mail points to are 64 px PNGs in the shop\'s public folder',async()=>{
 const {readFileSync}=await import('node:fs');
 for(const name of ['google','instagram','tiktok']){
  const b=readFileSync(new URL(`../../../apps/ordering/public/images/mail/${name}.png`,import.meta.url));
  assert.deepEqual([...b.subarray(0,8)],[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a],`${name} is a PNG`);
  assert.deepEqual([b.readUInt32BE(16),b.readUInt32BE(20)],[64,64],`${name} is 64x64 (2x of 32 px)`);
  assert.equal(b.subarray(-8,-4).toString('latin1'),'IEND',`${name} is complete (ends with IEND)`);
 }
});

test('empty links are left out; without any link there is no block',()=>{
 const onlyInsta=mail('order_ready_pickup',{googleReview:'',googleProfile:null,instagram:'https://www.instagram.com/grillzwei/',tiktok:'   '});
 assert.ok(onlyInsta.html.includes('Hat’s geschmeckt?'));
 assert.ok(!onlyInsta.html.includes('class="km-review-btn"'),'no button without a review link');
 assert.ok(!onlyInsta.html.includes('Auf Google bewerten'));
 assert.deepEqual([...onlyInsta.html.matchAll(/class="km-review-link"[^>]*>([^<]+)<\/span><\/a>/g)].map(x=>x[1]),['Instagram']);
 assert.ok(!/Google-Profil|TikTok/.test(onlyInsta.text));
 const onlyReview=mail('delivered',{googleReview:'https://g.page/r/grill-zwei/review'});
 assert.ok(onlyReview.html.includes('class="km-review-btn"'));
 assert.ok(!onlyReview.html.includes('Hier findest du uns'),'no profile row without profiles');
 for(const links of [null,undefined,{},{googleReview:'',googleProfile:null,instagram:' ',tiktok:undefined}]){
  const r=m.composeCustomerMail({template:tpl('delivered'),order:order(),business:{...business(),links}});
  assert.ok(!r.html.includes('km-review'),`no block for ${JSON.stringify(links)}`);
  assert.ok(!r.text.includes('Hat’s geschmeckt?'));
  assert.equal(r.html,m.composeCustomerMail({template:tpl('delivered'),order:order(),business:{...business(),links:undefined}}).html,'same mail as before the feature');
 }
});

test('links are escaped; anything but https is left out',()=>{
 const r=mail('delivered',{googleReview:'https://search.google.com/local/writereview?placeid=abc&hl=de',
  googleProfile:'javascript:alert(1)',instagram:'http://www.instagram.com/grillzwei/',tiktok:'https://www.tiktok.com/@x"><script>alert(1)</script>'});
 assert.ok(r.html.includes('href="https://search.google.com/local/writereview?placeid=abc&amp;hl=de"'),'& escaped in the href');
 assert.ok(!r.html.includes('placeid=abc&hl'),'no raw & in the HTML');
 assert.ok(!/javascript:|http:\/\/www\.instagram|<script|tiktok\.com\/@x/.test(r.html),'unsafe addresses dropped');
 assert.ok(!/javascript:|http:\/\/www\.instagram|<script/.test(r.text));
 assert.ok(!r.html.includes('Hier findest du uns'),'no profile row when every profile address was dropped');
 for(const v of [42,{x:1},['https://a.example']])assert.ok(!mail('delivered',{googleReview:v}).html.includes('km-review'),`non-string ${JSON.stringify(v)}`);
});

test('order-notifications: the links of the payload reach the Geliefert mail, not the Unterwegs mail',()=>{
 const payload=(key,event=key)=>({event,template:{...tpl(key),enabled:true},
  order:{id:'o-1',orderNumber:'48213',customerOrderNumber:'48213',customerName:'Ada',customerEmail:'ada@example.invalid',orderType:'delivery',
   paymentMethod:'stripe',totalCents:1550,estimatedReadyAt:null,items:[{name:'Köfte',quantity:1,lineTotalCents:1550}]},
  tenant:{name:'Tenant Zwei',currency:'EUR',timezone:'Europe/Berlin',phone:null,email:null,address:null,links:LINKS},
  email:{senderName:'Grill Zwei',senderEmail:'orders@tenant.invalid',replyToEmail:null,brandName:'Grill Zwei',restaurantEmail:null,
   emailDomain:'tenant.invalid',domainStatus:'verified',ordersLocalPart:'bestellung'}});
 const delivered=fn.renderCustomerMail(payload('delivered'));
 assert.ok(delivered.ok&&delivered.mail.html.includes('https://www.tiktok.com/@grillzwei')&&delivered.mail.text.includes('Instagram: https://www.instagram.com/grillzwei/'));
 const pickup=fn.renderCustomerMail(payload('order_ready_pickup','order_ready'));
 assert.ok(pickup.ok&&pickup.mail.html.includes('Hat’s geschmeckt?'));
 const onTheWay=fn.renderCustomerMail(payload('delivery_started'));
 assert.ok(onTheWay.ok&&!onTheWay.mail.html.includes('Hat’s geschmeckt?'));
 const legacy=payload('delivered');delete legacy.tenant.links;
 const r=fn.renderCustomerMail(legacy);
 assert.ok(r.ok&&!r.mail.html.includes('km-review'),'a payload without links (before the migration) sends the mail as before');
});

test('the inbox preview line stays the status text, also with a one-paragraph body',()=>{
 for(const key of m.REVIEW_MAILS){
  const r=m.composeCustomerMail({template:{key,subject:'Betreff',body:'Deine Bestellung ist da.'},order:order(),business:business()});
  const pre=r.html.match(/<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">([^<]*)<\/div>/)[1];
  assert.equal(pre,'Deine Bestellung ist da.',key);
  assert.ok(r.text.includes('Hat’s geschmeckt?'),key);
 }
});
