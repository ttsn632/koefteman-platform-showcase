// Freunde werben, the 2-€ offer (apps/ordering/src/referral.ts, ReferralOffer.tsx, docs/EMPFEHLUNGEN.md "Angebot im
// Shop", "Nach der Bestellung", "Teilnahmebedingungen"): which offer the banner shows (a referred friend's welcome
// reward first, else the offer for every customer account), its price for one piece and when the business's banner
// image may be used, taking the account offer, the prompt after an order (signed in, once a day, rewards from the
// settings) and the terms written from the settings. The server side is in supabase/tests/referral_welcome. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
function compile(file,replace={}){
 let js=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries(replace))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return js;
}
const react={'react/jsx-runtime':import.meta.resolve('react/jsx-runtime'),react:import.meta.resolve('react')};
const storageUrl=dataUrl(compile('shopStorage.ts'));
const legalUrl=dataUrl(compile('legal.ts'));
const referralUrl=dataUrl(compile('referral.ts',{'./shopStorage':storageUrl,'./legal':legalUrl}));
const R=await import(referralUrl);
const L=await import(legalUrl);
const O=await import(dataUrl(compile('ReferralOffer.tsx',{'./referral':referralUrl,'./WhatsAppIcon':dataUrl(compile('WhatsAppIcon.tsx',react)),...react})));
const LV=await import(dataUrl(compile('LegalViews.tsx',{'./legal':legalUrl,'./ConsentViews':dataUrl('export function CookieSettingsLink(){return null}export function TrackingStorageInfo(){return null}'),
 './schueler':dataUrl(compile('schueler.ts')),...react})));
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const memory=()=>{const data=new Map();return{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k),data}};
const money=c=>`${(c/100).toFixed(2).replace('.',',')} €`;
const KOEFTEMAN='cafe0000-0000-4000-8000-00000000f00d';
const BUN='11111111-1111-4111-8111-111111111111', MENU='22222222-2222-4222-8222-222222222222';
// The owner's planned settings: friend 2 € Köfte-Brötchen (5,50 €), referrer 5 € voucher, no minimum, brake 5 in 30 days.
const TWO_EURO={label:'Köfte-Brötchen für 2 €',type:'amount_off',percent:null,amountCents:350,minOrderCents:0,combinable:false,endsAt:null,rewardPercent:null,productIds:[BUN]};
const VOUCHER={label:'5 € Gutschein',type:'amount_off',percent:null,amountCents:500,minOrderCents:1000,combinable:false,endsAt:'2026-12-31T22:59:59Z',rewardPercent:null,productIds:[]};
const PROGRAM={enabled:true,signedIn:true,minOrderCents:0,referrerReward:VOUCHER,inviteeReward:TWO_EURO,maxRewardsPerPeriod:5,rewardPeriodDays:30,
 code:'AH69VHQY',invites:[],rewards:[],referredBy:null,memberReward:TWO_EURO,memberOffer:{...TWO_EURO,status:'available',code:null}};
const welcome=(over={})=>({...TWO_EURO,id:'g1',recipient:'invitee',code:'REF-WELCOME01',status:'available',createdAt:'2026-11-18T10:00:00Z',...over});
const sells=id=>id===BUN;

test('parsing: reward conditions, products (ids only), the brake and the account offer; junk is dropped',()=>{
 const m=R.toMyReferral({...PROGRAM,inviteeReward:{...TWO_EURO,productIds:[BUN,'<script>',7]},rewards:[welcome()],memberOffer:{...TWO_EURO,status:'available',code:'REF-SHOULDNOT'}});
 assert.deepEqual(m.inviteeReward.productIds,[BUN]);
 assert.equal(m.referrerReward.minOrderCents,1000);
 assert.equal(m.referrerReward.endsAt,'2026-12-31T22:59:59Z');
 assert.equal(m.maxRewardsPerPeriod,5);
 assert.equal(m.rewardPeriodDays,30);
 assert.deepEqual(m.rewards[0].reward.productIds,[BUN]);
 assert.equal(m.memberOffer.code,'REF-SHOULDNOT','an available offer keeps its code');
 assert.equal(R.toMyReferral({...PROGRAM,memberOffer:{...TWO_EURO,status:'redeemed',code:'REF-USED'}}).memberOffer.code,null,'no code once used');
 assert.equal(R.toMyReferral({...PROGRAM,memberOffer:{...TWO_EURO,status:'weird'}}).memberOffer,null);
 assert.equal(R.toMyReferral({...PROGRAM,maxRewardsPerPeriod:null}).maxRewardsPerPeriod,null,'no brake');
});

test('banner offer: the welcome reward first, else the account offer; only signed in, program on and with a product the shop sells',()=>{
 const info=extra=>R.toMyReferral({...PROGRAM,...extra});
 assert.deepEqual(R.shopOffer(info({rewards:[welcome()]}),sells),{kind:'welcome',code:'REF-WELCOME01',label:'Köfte-Brötchen für 2 €',reward:R.toMyReferral({rewards:[welcome()]}).rewards[0].reward,productId:BUN});
 const member=R.shopOffer(info(),sells);
 assert.equal(member.kind,'member');
 assert.equal(member.code,null,'the account offer has no code until it is taken');
 assert.equal(R.shopOffer(info({rewards:[welcome({status:'redeemed',code:null})],memberOffer:null}),sells),null,'used welcome reward: no banner');
 assert.equal(R.shopOffer(info({rewards:[welcome({status:'held',code:null})],memberOffer:null}),sells),null,'held welcome reward: no banner');
 assert.equal(R.shopOffer(info({memberOffer:{...TWO_EURO,status:'redeemed'}}),sells),null,'used account offer: no banner');
 assert.equal(R.shopOffer(info({enabled:false}),sells),null,'program off');
 assert.equal(R.shopOffer(info({signedIn:false,memberOffer:null}),sells),null,'guests');
 assert.equal(R.shopOffer(info(),()=>false),null,'product not in the shop (sold out, coming soon)');
 assert.equal(R.shopOffer(null,sells),null);
 // A coupon for two products: the first the shop sells.
 assert.equal(R.shopOffer(info({memberOffer:{...TWO_EURO,productIds:[MENU,BUN],status:'available'}}),sells).productId,BUN);
});

test('price of one piece and the banner image: only while the offer is exactly what the image says',()=>{
 assert.equal(R.offerPriceCents(TWO_EURO,550),200);
 assert.equal(R.offerPriceCents({...TWO_EURO,amountCents:900},550),0,'never below 0');
 assert.equal(R.offerPriceCents({...TWO_EURO,type:'percent_off',percent:50,amountCents:null},550),275);
 assert.equal(R.offerPriceCents({...TWO_EURO,type:'free_product',amountCents:null,rewardPercent:100},550),0);
 assert.equal(R.offerPriceCents({...TWO_EURO,minOrderCents:1000},550),null,'one piece does not reach the minimum');
 assert.equal(R.offerPriceCents({...TWO_EURO,type:'buy_x_get_y'},550),null);
 assert.equal(R.offerImage(KOEFTEMAN,200,550).src,'/images/angebote/koefte-broetchen-2-euro.webp');
 assert.equal(R.offerImage(KOEFTEMAN,150,550),null,'another price: the image would lie');
 assert.equal(R.offerImage(KOEFTEMAN,100,550),null,'the old 1-€ price no longer matches the image');
 assert.equal(R.offerImage(KOEFTEMAN,200,600),null,'another old price');
 assert.equal(R.offerImage('other-tenant',200,550),null,'only Köfteman shows its image');
 assert.equal(R.shortMoney(100,money),'1 €');
 assert.equal(R.shortMoney(150,money),'1,50 €');
});

test('taking the account offer: one call, its personal code; nothing on an error or when it is gone',async()=>{
 const calls=[];
 const db=answer=>({rpc:async(name,args)=>{calls.push([name,args]);return answer}});
 const taken=await R.takeMemberOffer(db({data:{...TWO_EURO,status:'available',code:'REF-ABCDEFGHJK'},error:null}),'t1');
 assert.equal(taken.code,'REF-ABCDEFGHJK');
 assert.deepEqual(calls,[['take_member_offer_v1',{p_tenant_id:'t1'}]]);
 assert.equal(await R.takeMemberOffer(db({data:null,error:null}),'t1'),null);
 assert.equal(await R.takeMemberOffer(db({data:null,error:{message:'42501'}}),'t1'),null);
 assert.equal((await R.takeMemberOffer(db({data:{...TWO_EURO,status:'redeemed',code:'X'},error:null}),'t1')).code,null);
});

test('banner and dialog: the image with a spoken label, else drawn from the data; "Ab in den Wagen" and the terms',()=>{
 const offer=R.shopOffer(R.toMyReferral({...PROGRAM,rewards:[welcome()]}),sells);
 const view={offer,productName:'Köfte-Brötchen',priceCents:200,wasCents:550,image:R.offerImage(KOEFTEMAN,200,550)};
 const banner=renderToStaticMarkup(h(O.OfferBanner,{view,money,onOpen(){}}));
 assert.match(banner,/<img class="mc-img offer-image" src="\/images\/angebote\/koefte-broetchen-2-euro.webp"/);
 assert.match(banner,/Köfte-Brötchen für 2 € statt 5,50 €\. Angebot ansehen/);
 const drawn=renderToStaticMarkup(h(O.OfferBanner,{view:{...view,priceCents:150,image:null},money,onOpen(){}}));
 assert.ok(!/<img/.test(drawn),'no image when it would not match');
 assert.match(drawn,/offer-plain-title">Köfte-Brötchen<.*für 1,50 €.*<b>1,50 €<\/b><s>5,50 €<\/s>/);
 const dialog=renderToStaticMarkup(h(O.OfferDialog,{view,money,busy:false,error:'',onTake(){},onClose(){}}));
 assert.match(dialog,/role="dialog" aria-modal="true" aria-labelledby="offer-title"/);
 assert.match(dialog,/<h2 id="offer-title">Dein Köfte-Brötchen für 2 €<\/h2>/);
 assert.match(dialog,/über die Einladung deines Freundes/);
 assert.match(dialog,/AB IN DEN WAGEN/);
 assert.match(dialog,/href="\/freunde-werben-bedingungen"[^>]*>Teilnahmebedingungen/);
 const member=renderToStaticMarkup(h(O.OfferDialog,{view:{...view,offer:{...offer,kind:'member',code:null}},money,busy:true,error:'Weg.',onTake(){},onClose(){}}));
 assert.match(member,/NUR FÜR DEIN KUNDENKONTO/);
 assert.ok(!/Einladung deines Freundes/.test(member));
 assert.match(member,/disabled=""[^>]*>EINEN MOMENT/);
 assert.match(member,/role="alert">Weg\./);
});

test('after an order: signed in with a code and the program on, at most once a day per account; texts from the settings',()=>{
 const info=R.toMyReferral(PROGRAM);
 const store=memory();
 const day=new Date('2026-11-18T12:00:00');
 assert.equal(R.promptsAfterOrder(info,store,day),true);
 R.notePromptShown(info,store,day);
 assert.equal(R.promptsAfterOrder(info,store,new Date('2026-11-18T21:00:00')),false,'twice on one day');
 assert.equal(R.promptsAfterOrder(info,store,new Date('2026-11-19T09:00:00')),true,'the next day again');
 assert.equal(R.promptsAfterOrder({...info,code:'OTHERACC1'},store,day),true,'another account on this device');
 assert.equal(R.promptsAfterOrder({...info,signedIn:false,code:null},memory(),day),false,'guests');
 assert.equal(R.promptsAfterOrder({...info,enabled:false},memory(),day),false,'program off');
 assert.equal(R.promptsAfterOrder({...info,referrerReward:null},memory(),day),false,'nothing to promise');
 assert.equal(R.promptsAfterOrder(info,{getItem(){throw new Error('blocked')}},day),false,'storage blocked: no prompt');
 assert.ok(L.STORAGE_INVENTORY.some(e=>e.key==='koefteman.ordering.referral-prompt.v1'&&e.storage==='localStorage'),'listed on /cookies');
 const html=renderToStaticMarkup(h(O.ReferralPrompt,{info,shopName:'Köfteman',origin:'https://koefteman.de',money,onClose(){}}));
 assert.match(html,/<h2 id="referral-prompt-title">Werbe jetzt deine Freunde<\/h2>/);
 assert.match(html,/Für jede erste Bestellung eines Freundes über deinen Link bekommst du: <strong>5 € Gutschein<\/strong>\. Dein Freund bekommt: <strong>Köfte-Brötchen für 2 €<\/strong>\./);
 const wa=html.match(/href="(https:\/\/api\.whatsapp\.com\/send\?text=[^"]+)"/);
 assert.equal(new URL(wa[1].replaceAll('&amp;','&')).searchParams.get('text'),R.whatsAppText(info,'Köfteman','https://koefteman.de/?ref=AH69VHQY',money),'the usual ready-made text');
 assert.match(html,/SPÄTER/);
 const min=renderToStaticMarkup(h(O.ReferralPrompt,{info:{...info,minOrderCents:1500,inviteeReward:null},shopName:'X',origin:'https://x.example',money,onClose(){}}));
 assert.match(min,/erste Bestellung ab 15,00 € eines Freundes/);
 assert.ok(!/Dein Freund bekommt/.test(min));
});

test('terms page: written from the settings (2 € for the friend, 5 € voucher, no minimum, brake), provider address',()=>{
 const info=R.toMyReferral(PROGRAM);
 const terms=R.referralTerms(info,{name:'Köfteman',host:'koefteman.de'},R.providerOf({name:'Köfteman',address_line1:'Am Eleonorenring 45',postal_code:'61231',city:'Bad Nauheim'}),money);
 const all=terms.join('\n');
 assert.match(terms[0],/Kundenkonto auf koefteman\.de .*„Mein Konto → Freunde werben“/);
 assert.match(all,/über einen solchen Link registriert, erhält einmalig: Köfte-Brötchen für 2 €\./);
 assert.match(all,/Kundinnen und Kunden, die sich vor Beginn dieses Angebots bereits registriert hatten, erhalten außerdem einmal je Kundenkonto: Köfte-Brötchen für 2 €/);
 assert.match(all,/Später angelegte Kundenkonten erhalten es nicht, sondern nur das Willkommensangebot über einen Empfehlungslink\./);
 assert.match(all,/Je Kundenkonto gibt es nur eines der beiden Angebote: .*wer dieses Angebot genommen hat, erhält über einen Empfehlungslink kein Willkommensangebot\./);
 assert.match(all,/erste Bestellung nach der Registrierung, unabhängig vom Bestellwert, ab/,'no minimum for the friend');
 assert.match(all,/ab \(Abholung erfolgt, nicht storniert oder erstattet\), erhält die werbende Person/,'only a picked-up first order qualifies');
 assert.ok(!/Lieferung zugestellt/.test(all),'delivery does not qualify in the terms');
 assert.match(all,/erhält die werbende Person einen persönlichen Gutschein: 5 € Gutschein\. Das gilt für jede eingeladene Person einmal\./);
 assert.match(all,/Der Gutschein ist nur einmal und nur mit dem eigenen Kundenkonto bei einer Online-Bestellung einlösbar, ab 10,00 € Warenwert, nicht mit anderen Rabatten kombinierbar, gültig bis 31\.12\.2026\. Keine Barauszahlung, keine Übertragung\./);
 assert.match(all,/höchstens 5 Gutscheine innerhalb von 30 Tagen/);
 assert.match(all,/Missbrauch/);
 assert.equal(terms.at(-1),'Anbieter: Köfteman, Am Eleonorenring 45, 12345 Musterstadt.');
 assert.ok(!/60 Tage/.test(all),'no validity the system does not enforce');
 const memberOnly=R.referralTerms({...info,inviteeReward:null},{name:'Köfteman',host:'koefteman.de'},null,money).join('\n');
 assert.match(memberOnly,/einmal je Kundenkonto: Köfte-Brötchen für 2 €.*Später angelegte Kundenkonten erhalten es nicht\./);
 assert.ok(!/Willkommensangebot|nur eines der beiden Angebote/.test(memberOnly),'no welcome offer promised without one');
 const other=R.referralTerms({...info,minOrderCents:1500,maxRewardsPerPeriod:null,inviteeReward:null,memberReward:null},{name:'',host:''},null,money).join('\n');
 assert.match(other,/mit einem Warenwert von mindestens 15,00 €/);
 assert.ok(!/höchstens .* Gutscheine|einmalig:|einmal je Kundenkonto|Anbieter:/.test(other),'no brake, no welcome, no account offer, no provider: not mentioned');
});

test('footer: the terms link only while Freunde werben is on; the path is its own page, not the AGB',()=>{
 assert.equal(R.REFERRAL_TERMS_PATH,'/freunde-werben-bedingungen');
 assert.equal(L.legalPageForPath('/freunde-werben-bedingungen'),null,'not one of the provider-fed legal texts');
 assert.match(renderToStaticMarkup(h(LV.SiteFooter,{referral:true})),/<a href="\/freunde-werben-bedingungen">Freunde werben<\/a>/);
 assert.ok(!/freunde-werben-bedingungen/.test(renderToStaticMarkup(h(LV.SiteFooter))));
});

// ---------- The promo card on the start page (docs/EMPFEHLUNGEN.md "Werbung auf der Startseite") ----------
const BUN_PRODUCT=id=>id===BUN?{name:'Köfte-Brötchen',priceCents:550}:null;
const GUEST={...PROGRAM,signedIn:false,code:null,memberOffer:null};
test('promo card: everyone while the program is on, never twice next to the 1-€ banner, amounts from the coupons',()=>{
 const info=extra=>R.toMyReferral({...GUEST,...extra});
 const guest=R.referralPromo(info(),false,BUN_PRODUCT,KOEFTEMAN,money);
 assert.equal(guest.friend,'Köfte-Brötchen für 2 €','the friend: product and price of one piece from the welcome coupon');
 assert.equal(guest.own,'5 € Gutschein','the referrer: the label of the configured coupon');
 assert.equal(guest.image.src,'/images/angebote/freunde-werben-2-euro-5-euro.webp');
 // Signed in without the banner (offer used, or none for this account): the card too.
 assert.ok(R.referralPromo(R.toMyReferral({...PROGRAM,inviteeReward:TWO_EURO,memberOffer:{...TWO_EURO,status:'redeemed'}}),false,BUN_PRODUCT,KOEFTEMAN,money));
 // Signed in with the personal 1-€ banner on screen: no card.
 assert.equal(R.referralPromo(R.toMyReferral(PROGRAM),true,BUN_PRODUCT,KOEFTEMAN,money),null,'the banner already shows it');
 assert.equal(R.referralPromo(info({enabled:false}),false,BUN_PRODUCT,KOEFTEMAN,money),null,'program off');
 assert.equal(R.referralPromo(info({referrerReward:null}),false,BUN_PRODUCT,KOEFTEMAN,money),null,'no reward set');
 assert.equal(R.referralPromo(null,false,BUN_PRODUCT,KOEFTEMAN,money),null,'not loaded');
});
test('promo card: the owner\'s image only while friend price, product price and voucher are exactly what it says',()=>{
 const promo=(extra,product=BUN_PRODUCT,tenant=KOEFTEMAN)=>R.referralPromo(R.toMyReferral({...GUEST,...extra}),false,product,tenant,money);
 assert.equal(promo({}).image.voucherCents,500);
 assert.equal(promo({}).image.priceCents,200);
 assert.equal(promo({inviteeReward:{...TWO_EURO,amountCents:450}}).image,null,'another friend price (the earlier offer): the 2-€ artwork would be wrong');
 assert.equal(promo({referrerReward:{...VOUCHER,amountCents:1000,label:'10 € Gutschein'}}).image,null,'other voucher');
 assert.equal(promo({referrerReward:{...VOUCHER,type:'percent_off',percent:10,amountCents:null,label:''}}).own,'10 % Rabatt');
 assert.equal(promo({inviteeReward:{...TWO_EURO,amountCents:300}}).image,null,'friend pays 2,50 €');
 assert.equal(promo({inviteeReward:{...TWO_EURO,amountCents:300}}).friend,'Köfte-Brötchen für 2,50 €');
 assert.equal(promo({},id=>id===BUN?{name:'Köfte-Brötchen',priceCents:600}:null).image,null,'product price changed');
 assert.equal(promo({},BUN_PRODUCT,'other-tenant').image,null,'another business');
 // Product not sold (sold out, coming soon): the coupon's label, no product image.
 const unsold=promo({},()=>null);
 assert.equal(unsold.friend,'Köfte-Brötchen für 2 €');
 assert.equal(unsold.productName,null);
 assert.equal(unsold.image,null);
 // No welcome reward: only the referrer's.
 assert.equal(promo({inviteeReward:null}).friend,null);
 assert.equal(promo({inviteeReward:null}).image,null);
});
test('promo card markup: image card with the call to action; drawn card names both rewards',()=>{
 const withImage=renderToStaticMarkup(h(O.ReferralPromoCard,{promo:R.referralPromo(R.toMyReferral(GUEST),false,BUN_PRODUCT,KOEFTEMAN,money),money,onInvite(){}}));
 assert.match(withImage,/<img class="mc-img offer-image" src="\/images\/angebote\/freunde-werben-2-euro-5-euro.webp"/);
 assert.match(withImage,/Jetzt Freunde einladen/);
 assert.match(withImage,/class="sr-only">Freunde werben\. Dein Freund bekommt: <strong>Köfte-Brötchen für 2 €<\/strong>\. Du bekommst: <strong>5 € Gutschein<\/strong>/);
 assert.ok(!/referral-promo-text/.test(withImage),'the image says it, no caption repeating it');
 const drawn=renderToStaticMarkup(h(O.ReferralPromoCard,{promo:R.referralPromo(R.toMyReferral({...GUEST,minOrderCents:1500,inviteeReward:{...TWO_EURO,amountCents:300}}),false,BUN_PRODUCT,KOEFTEMAN,money),money,onInvite(){}}));
 assert.ok(!/<img/.test(drawn));
 assert.match(drawn,/<b>2,50 €<\/b><s>5,50 €<\/s>/);
 assert.match(drawn,/Dein Freund bekommt: <strong>Köfte-Brötchen für 2,50 €<\/strong>\. Du bekommst: <strong>5 € Gutschein<\/strong>, sobald die erste Bestellung ab 15,00 € deines Freundes abgeholt ist\./);
 const own=renderToStaticMarkup(h(O.ReferralPromoCard,{promo:R.referralPromo(R.toMyReferral({...GUEST,inviteeReward:null}),false,BUN_PRODUCT,KOEFTEMAN,money),money,onInvite(){}}));
 assert.match(own,/Du bekommst: <strong>5 € Gutschein<\/strong>, sobald die erste Bestellung eines Freundes über deinen Link/);
 assert.ok(!/Dein Freund/.test(own));
});
