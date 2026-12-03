// Stamp-card loyalty in the shop (apps/ordering/src/loyalty.ts, LoyaltyViews.tsx, docs/TREUEPROGRAMM.md): status
// parsing, the card rules and conditions, the cart preview, the redeemable rewards and the reward choice, the order
// item a reward line sends, the German texts for the RPC's refusals, the rendered panel and the terms page. The counting and the redemption itself are tested in supabase/tests/loyalty. No network.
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
const labelsUrl=dataUrl(compile('../../../packages/database/src/productLabels.ts'));
const loyaltyUrl=dataUrl(compile('loyalty.ts',{'@koefteman/database/product-labels':labelsUrl}));
const L=await import(loyaltyUrl);
const V=await import(dataUrl(compile('LoyaltyViews.tsx',{'./loyalty':loyaltyUrl,'react/jsx-runtime':import.meta.resolve('react/jsx-runtime')})));
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const RAW={signedIn:true,cards:[
 {id:'card-1',name:'Köfte-Karte',stampsRequired:10,stamps:12,rewardAvailable:true,rewardProduct:{id:'koefte',name:'Köfte im Brot',available:true},qualifyingProducts:[{id:'koefte',name:'Köfte im Brot'}]},
 {id:'card-2',name:'Pide-Karte',stampsRequired:5,stamps:2,rewardAvailable:false,rewardProduct:{id:'cola',name:'Cola',available:true},qualifyingProducts:[{id:'pide',name:'Pide'},{id:'lahmacun',name:'Lahmacun'}]},
 {id:7,name:'kaputt'},{id:'card-3',name:'ohne Prämie'}]};
const FREE=', Extras und Liefergebühr wie üblich';
const line=(product,quantity=1,reward=null,options=[])=>({id:`${product}-${quantity}`,product:{id:product},quantity,options,reward,preparation_note:''});

test('status: well-formed cards are kept, broken ones dropped, guests are not signed in', () => {
 const s=L.toLoyaltyStatus(RAW);
 assert.equal(s.signedIn,true);
 assert.deepEqual(s.cards.map(c=>c.id),['card-1','card-2']);
 assert.deepEqual(L.toLoyaltyStatus(null),{signedIn:false,termsText:null,cards:[]});
 assert.equal(L.toLoyaltyStatus({signedIn:'yes',cards:'x'}).signedIn,false);
});

test('progress is capped at the stamps a reward needs; the rule names products and reward', () => {
 const [koefte,pide]=L.toLoyaltyStatus(RAW).cards;
 assert.equal(L.progressLabel(koefte),'10/10');
 assert.equal(L.progressLabel(pide),'2/5');
 assert.equal(L.cardRule(pide),'5× Pide, Lahmacun = 1× Cola gratis'+FREE);
});

test('redeemable: signed in, reward available and not already in the cart', () => {
 const s=L.toLoyaltyStatus(RAW);
 assert.deepEqual(L.redeemableCards(s,[]).map(c=>c.id),['card-1']);
 assert.deepEqual(L.redeemableCards(s,[line('koefte',1,{cardId:'card-1',cardName:'Köfte-Karte'})]),[]);
 assert.deepEqual(L.redeemableCards({...s,signedIn:false},[]),[]);
 assert.deepEqual(L.redeemableCards(null,[]),[]);
});

test('stamps from the cart count qualifying items only, never the reward line', () => {
 const [koefte,pide]=L.toLoyaltyStatus(RAW).cards;
 const cart=[line('koefte',3),line('cola',2),line('koefte',1,{cardId:'card-1',cardName:'Köfte-Karte'}),line('lahmacun',2)];
 assert.equal(L.stampsFromCart(koefte,cart),3);
 assert.equal(L.stampsFromCart(pide,cart),2);
});

test('order item: a reward line sends stamp_card_id with quantity 1; other lines are unchanged', () => {
 assert.deepEqual(L.orderItem({...line('koefte',2),options:[{id:'kaese'}],preparation_note:' scharf '}),
  {product_id:'koefte',quantity:2,option_ids:['kaese'],preparation_note:'scharf'});
 assert.deepEqual(L.orderItem(line('koefte',3,{cardId:'card-1',cardName:'Köfte-Karte'},[{id:'kaese'}])),
  {product_id:'koefte',quantity:1,option_ids:['kaese'],preparation_note:null,stamp_card_id:'card-1'});
});

test('refusals of the order RPC get German texts; other errors are left to the caller', () => {
 assert.equal(L.loyaltyOrderError({hint:'loyalty_account_required',message:'Loyalty rewards require a customer account'},false),L.LOYALTY_ACCOUNT_REQUIRED);
 assert.equal(L.loyaltyOrderError({hint:'loyalty_reward_unavailable'},true),L.LOYALTY_REWARD_UNAVAILABLE);
 assert.equal(L.loyaltyOrderError({hint:'zero_total_online_payment'},true),L.ZERO_TOTAL_ONLINE,'a registered customer is pointed to cash');
 assert.equal(L.loyaltyOrderError({hint:'zero_total_online_payment'},false),L.ZERO_TOTAL_ONLINE_GUEST,'a guest cannot pay cash and is pointed to an account');
 assert.equal(L.loyaltyOrderError({message:'Restaurant is currently closed'},true),null);
 assert.equal(L.loyaltyOrderError(null,true),null);
});

test('loading: the shop RPC with the tenant; an error or exception shows no loyalty block', async () => {
 const calls=[];
 const ok={rpc:async(name,args)=>{calls.push([name,args]);return{data:RAW,error:null}}};
 assert.equal((await L.loadLoyaltyStatus(ok,'tenant-1')).cards.length,2);
 assert.deepEqual(calls,[['get_loyalty_status_v1',{p_tenant_id:'tenant-1'}]]);
 assert.equal(await L.loadLoyaltyStatus({rpc:async()=>({data:null,error:{message:'boom'}})},'t'),null);
 assert.equal(await L.loadLoyaltyStatus({rpc:async()=>{throw new Error('offline')}},'t'),null);
});

test('panel: progress and redeem button when signed in, an account hint for guests, nothing without cards', () => {
 const s=L.toLoyaltyStatus(RAW);
 const html=renderToStaticMarkup(h(V.LoyaltyPanel,{status:s,redeemable:L.redeemableCards(s,[]),onRedeem:()=>{}}));
 assert.match(html,/TREUEKARTE/);
 assert.match(html,/aria-label="Köfte-Karte: 10 von 10 Stempeln"[^>]*>VOLL!/);
 assert.match(html,/<strong>2\/5<\/strong><span>Stempel<\/span>/);
 assert.match(html,/aria-valuenow="2"/);
 assert.equal((html.match(/PRÄMIE EINLÖSEN/g)??[]).length,1,'only the full card offers its reward');
 assert.match(html,/PRÄMIE EINLÖSEN · 1× KÖFTE IM BROT GRATIS/);
 const guest=renderToStaticMarkup(h(V.LoyaltyPanel,{status:{...s,signedIn:false}}));
 assert.match(guest,/Stempel sammelst du nur mit Kundenkonto: Es zählen nur Bestellungen, die du eingeloggt über die Webseite aufgibst\./);
 assert.match(guest,/10× Köfte im Brot = 1× Köfte im Brot gratis, Extras und Liefergebühr wie üblich/);
 assert.match(guest,/href="\/\?account=1">KUNDENKONTO ANLEGEN ODER EINLOGGEN/);
 assert.match(guest,/href="\/treueprogramm"/);
 assert.doesNotMatch(guest,/role="progressbar"/,'guests see no progress');
 assert.doesNotMatch(guest,/EINLÖSEN/);
 assert.equal(renderToStaticMarkup(h(V.LoyaltyPanel,{status:{signedIn:true,cards:[]}})),'');
 assert.equal(renderToStaticMarkup(h(V.RewardTag,{cardName:'Köfte-Karte'})),'<span class="loyalty-reward-tag">TREUEPRÄMIE · Köfte-Karte</span>');
});

// Two catalogue products share the name "Köfte Classic" (two sizes); both earn stamps.
const classic=(reward,extra={})=>L.toLoyaltyStatus({signedIn:true,cards:[{id:'c',name:'Köfte-Karte',stampsRequired:10,stamps:10,rewardAvailable:true,
 rewardProduct:{id:reward,name:'Köfte Classic',available:true,categoryName:'Brot',priceCents:reward==='small'?750:1050,...(reward==='large'?extra:{})},
 qualifyingProducts:[{id:'small',name:'Köfte Classic',categoryName:'Brot',priceCents:750},{id:'large',name:'Köfte Classic',categoryName:'Brot',priceCents:1050,...extra}]}]}).cards[0];

test('rule: same-named products are told apart where needed, the reward variant is visible', () => {
 const c=classic('small');
 assert.equal(L.cardRule(c),'10× Köfte Classic (7,50 €), Köfte Classic (10,50 €) = 1× Köfte Classic (7,50 €) gratis'+FREE);
 assert.equal(L.rewardLabel(c),'Köfte Classic (7,50 €)');
 assert.equal(L.cardRule(classic('large',{categoryName:'Menü'})),'10× Köfte Classic (Brot), Köfte Classic (Menü) = 1× Köfte Classic (Menü) gratis'+FREE);
 assert.equal(L.cardRule(classic('small',{priceCents:750})),'10× Köfte Classic = 1× Köfte Classic gratis'+FREE,'indistinguishable products are listed once');
 const dup=classic('large');dup.qualifyingProducts.push({id:'small-copy',name:'Köfte Classic',categoryName:'Brot',priceCents:750});
 assert.equal(L.cardRule(dup),'10× Köfte Classic (7,50 €), Köfte Classic (10,50 €) = 1× Köfte Classic (10,50 €) gratis'+FREE,'a duplicate does not hide the variants that differ');
 const html=renderToStaticMarkup(h(V.LoyaltyPanel,{status:{signedIn:true,cards:[c]},redeemable:[c],onRedeem:()=>{}}));
 assert.match(html,/PRÄMIE EINLÖSEN · 1× KÖFTE CLASSIC \(7,50 €\) GRATIS/);
});

test('rule: unique names stay plain, also without category and price from older responses', () => {
 const s=L.toLoyaltyStatus(RAW);
 assert.equal(L.cardRule(s.cards[1]),'5× Pide, Lahmacun = 1× Cola gratis'+FREE);
 assert.equal(s.cards[0].rewardProduct.priceCents,null);
});

// Stamp card 2.0 (202610300401): the owner's examples "Latte vor 11: 5× → 1 Latte gratis", a delivery card (orders,
// minimum goods value, one per day, an excluded category), a website card with a reward to choose and payment
// filter, and a category card. Synthetic data only.
const product2=(id,name,available=true)=>({id,name,available});
const V2={signedIn:true,termsText:'  ',cards:[
 {id:'latte',name:'Latte vor 11',stampsRequired:5,stamps:3,rewardAvailable:false,rewardProduct:product2('latte','Latte'),rewardProducts:[product2('latte','Latte')],
  qualifyingProducts:[{id:'latte',name:'Latte'}],qualifyingCategories:[],countUnit:'item',allProducts:false,orderTypes:null,paymentMethods:null,minOrderCents:null,oneOrderPerDay:false,timeFrom:null,timeUntil:'11:00'},
 {id:'liefer',name:'Liefer-Karte',description:'Für alle, die liefern lassen.',stampsRequired:10,stamps:7,rewardAvailable:false,rewardProduct:product2('xxl','Menü XXL'),rewardProducts:[product2('xxl','Menü XXL')],
  qualifyingProducts:[],qualifyingCategories:[{id:'gutscheine',name:'Gutscheine',exclude:true}],countUnit:'order',allProducts:true,orderTypes:['delivery'],paymentMethods:null,minOrderCents:1500,oneOrderPerDay:true,timeFrom:null,timeUntil:null},
 {id:'web',name:'Webshop-Karte',stampsRequired:10,stamps:11,rewardAvailable:true,rewardProduct:product2('cola','Cola'),rewardProducts:[product2('cola','Cola'),product2('ayran','Ayran'),product2('wasser','Wasser',false)],
  qualifyingProducts:[],qualifyingCategories:[],countUnit:'order',allProducts:true,orderTypes:['pickup','delivery','bike'],paymentMethods:['cash','paypal'],minOrderCents:0,oneOrderPerDay:false,timeFrom:'7:00',timeUntil:null},
 {id:'drinks',name:'Getränke-Karte',stampsRequired:25,stamps:0,rewardAvailable:false,rewardProduct:product2('xxl','Menü XXL'),
  qualifyingProducts:[],qualifyingCategories:[{id:'getraenke',name:'Getränke',exclude:false}],countUnit:'item',allProducts:false,orderTypes:null,paymentMethods:null,minOrderCents:null,oneOrderPerDay:false,timeFrom:null,timeUntil:null}]};
const v2=()=>L.toLoyaltyStatus(V2);
const card2=id=>v2().cards.find(c=>c.id===id);
const item=(id,quantity=1,category_id=null,reward=null)=>({id:`${id}-${quantity}`,product:{id,category_id},quantity,options:[],reward,preparation_note:''});
const BERLIN='Europe/Berlin';
const at=iso=>new Date(iso); // 29.10.2026: Berlin is UTC+1

test('status 2.0: rules are parsed, unknown values dropped, the reward comes first among the choices', () => {
 const s=v2();
 assert.equal(s.termsText,null,'blank terms count as none');
 assert.equal(L.toLoyaltyStatus({...V2,termsText:'Unsere Bedingungen'}).termsText,'Unsere Bedingungen');
 const [latte,liefer,web,drinks]=s.cards;
 assert.equal(latte.timeUntil,'11:00');
 assert.equal(web.timeFrom,null,'a malformed time is no window');
 assert.deepEqual(web.orderTypes,['pickup','delivery']);
 assert.equal(web.minOrderCents,null);
 assert.deepEqual(web.rewardProducts.map(p=>p.id),['cola','ayran','wasser']);
 assert.deepEqual(drinks.rewardProducts.map(p=>p.id),['xxl'],'older responses without rewardProducts keep the reward');
 assert.equal(liefer.description,'Für alle, die liefern lassen.');
 assert.deepEqual(liefer.qualifyingCategories,[{id:'gutscheine',name:'Gutscheine',exclude:true}]);
 assert.equal(L.toLoyaltyStatus(RAW).cards[0].countUnit,'item','cards without the new fields count pieces as before');
});

test('rules and conditions: what counts, every filter, the time window and the free wording', () => {
 const [latte,liefer,web,drinks]=v2().cards;
 assert.equal(L.cardRule(latte),'5× Latte = 1× Latte gratis'+FREE);
 assert.deepEqual(L.cardConditions(latte),['nur Bestellungen vor 11:00 Uhr']);
 assert.equal(L.cardRule(liefer),'10 Lieferungen = 1× Menü XXL gratis'+FREE);
 assert.deepEqual(L.cardConditions(liefer),['nicht aus Kategorie Gutscheine','nur Lieferungen','ab 15,00 € Warenwert','höchstens 1 Bestellung pro Tag zählt']);
 assert.equal(L.cardRule(web),'10 Bestellungen = 1× Cola, Ayran oder Wasser nach Wahl gratis'+FREE);
 assert.deepEqual(L.cardConditions(web),['nur mit Barzahlung oder PayPal']);
 assert.equal(L.cardRule(drinks),'25× Kategorie Getränke = 1× Menü XXL gratis'+FREE);
 assert.equal(L.cardRule({...liefer,allProducts:false,qualifyingProducts:[{id:'k',name:'Köfte'}],orderTypes:null}),'10 Bestellungen mit Köfte = 1× Menü XXL gratis'+FREE);
 assert.equal(L.timeCondition('07:00','11:00'),'nur Bestellungen ab 07:00 und vor 11:00 Uhr');
 assert.equal(L.timeCondition('17:00',null),'nur Bestellungen ab 17:00 Uhr');
 assert.equal(L.timeCondition(null,null),null);
});

test('progress: the unit of the card and what is left until the reward', () => {
 const [latte,liefer,web]=v2().cards;
 assert.equal(`${L.progressLabel(liefer)} ${L.unitNoun(liefer,liefer.stampsRequired)}`,'7/10 Lieferungen');
 const remaining=card=>`${L.remainingLead(card)} ${L.rewardBadge(card)}`;
 assert.equal(remaining(liefer),'Noch 3 Lieferungen bis 1× Menü XXL gratis');
 assert.equal(remaining(latte),'Noch 2 Stempel bis 1× Latte gratis');
 assert.equal(remaining({...liefer,stamps:9}),'Noch 1 Lieferung bis 1× Menü XXL gratis');
 assert.equal(remaining(web),'Prämie bereit: 1× Cola, Ayran oder Wasser nach Wahl gratis');
 assert.equal(L.progressAriaLabel(latte),'Latte vor 11: 3 von 5 Stempeln');
 assert.equal(L.progressAriaLabel(liefer),'Liefer-Karte: 7 von 10 Lieferungen');
 assert.equal(L.progressAriaLabel({...latte,stampsRequired:1,stamps:0}),'Latte vor 11: 0 von 1 Stempel');
 assert.equal(L.unitNoun({...web,orderTypes:['pickup']},2),'Abholungen');
});

test('time window: the order time in the restaurant time zone, "vor 11:00" counts 10:59 and not 11:00', () => {
 const latte=card2('latte');
 const cart=[item('latte',2)];
 assert.equal(L.localTime(at('2026-10-29T09:59:00Z'),BERLIN),'10:59');
 assert.equal(L.localTime(at('2026-10-29T09:59:00Z'),'Nirgendwo/Ort'),'10:59','an unknown zone falls back to Berlin');
 assert.deepEqual(L.cardPreview(latte,cart,{now:at('2026-10-29T09:59:00Z'),timeZone:BERLIN}),{stamps:2,blockedBy:null});
 const late=L.cardPreview(latte,cart,{now:at('2026-10-29T10:00:00Z'),timeZone:BERLIN});
 assert.deepEqual(late,{stamps:0,blockedBy:'nur Bestellungen vor 11:00 Uhr'});
 assert.equal(L.previewText(latte,late,'pickup'),'Diese Bestellung zählt hier nicht: nur Bestellungen vor 11:00 Uhr.');
 assert.equal(L.previewText(latte,{stamps:2,blockedBy:null},'pickup'),'Mit dieser Bestellung: +2 Stempel, sobald sie abgeholt ist.');
 assert.equal(L.cardPreview(latte,cart,{now:at('2026-10-29T10:30:00Z'),timeZone:'UTC'}).stamps,2,'the restaurant time zone decides');
 assert.deepEqual(L.cardPreview(latte,[item('cola')],{now:at('2026-10-29T10:00:00Z'),timeZone:BERLIN}),{stamps:0,blockedBy:null},'no qualifying piece, no note');
});

test('cart preview: order cards count one order, filters hold it back, rewards and excluded categories never count', () => {
 const liefer=card2('liefer');
 const cart=[item('koefte',2,'hauptgerichte'),item('ayran',1,'getraenke')];
 const ok=L.cardPreview(liefer,cart,{orderType:'delivery',goodsCents:1600});
 assert.deepEqual(ok,{stamps:1,blockedBy:null});
 assert.equal(L.previewText(liefer,ok,'delivery'),'Mit dieser Bestellung: +1 Lieferung, sobald sie geliefert ist (falls heute noch keine Bestellung gezählt hat).');
 assert.deepEqual(L.cardPreview(liefer,cart,{orderType:'pickup',goodsCents:1600}),{stamps:0,blockedBy:'nur Lieferungen'});
 assert.deepEqual(L.cardPreview(liefer,cart,{orderType:'delivery',goodsCents:1499}),{stamps:0,blockedBy:'ab 15,00 € Warenwert'});
 assert.deepEqual(L.cardPreview(liefer,cart,{}),{stamps:1,blockedBy:null},'unknown order type and value do not hold the card back');
 assert.deepEqual(L.cardPreview(liefer,[item('gutschein',1,'gutscheine')],{orderType:'delivery',goodsCents:5000}),{stamps:0,blockedBy:null});
 assert.deepEqual(L.cardPreview(liefer,[item('xxl',1,'menues',{cardId:'liefer',cardName:'Liefer-Karte'})],{orderType:'delivery'}),{stamps:0,blockedBy:null});
 const web=card2('web');
 assert.deepEqual(L.cardPreview(web,cart,{paymentMethod:'stripe'}),{stamps:0,blockedBy:'nur mit Barzahlung oder PayPal'});
 assert.equal(L.stampsFromCart(web,cart,{paymentMethod:'paypal'}),1);
});

test('category cards: subcategories count through their parents, an exclusion wins', () => {
 const drinks=card2('drinks');
 const parents={getraenke:null,heiss:'getraenke',tee:'heiss',gutscheine:null};
 const cart=[item('chai',3,'tee'),item('cola',1,'getraenke')];
 assert.equal(L.stampsFromCart(drinks,cart,{},parents),4);
 assert.equal(L.stampsFromCart(drinks,cart),1,'without the category tree only the own category matches');
 const excluding={...drinks,qualifyingCategories:[...drinks.qualifyingCategories,{id:'heiss',name:'Heißgetränke',exclude:true}]};
 assert.equal(L.stampsFromCart(excluding,cart,{},parents),1);
 assert.equal(L.cardCovers({...drinks,qualifyingCategories:[{id:'a',name:'A',exclude:false}]},{id:'x',category_id:'a'},{a:'b',b:'a'}),true,'a cycle in the tree ends');
});

test('loading: the category tree only when a card names categories; a failing category query keeps the status', async () => {
 const calls=[];
 const query={select(cols){calls.push(['select',cols]);return this},eq(col,val){calls.push(['eq',col,val]);return Promise.resolve({data:[{id:'heiss',parent_id:'getraenke'},{id:'getraenke',parent_id:null}],error:null})}};
 const db=raw=>({rpc:async()=>({data:raw,error:null}),from:table=>{calls.push(['from',table]);return query}});
 const s=await L.loadLoyaltyStatus(db(V2),'tenant-1');
 assert.deepEqual(s.categoryParents,{heiss:'getraenke',getraenke:null});
 assert.deepEqual(calls,[['from','categories'],['select','id, parent_id'],['eq','tenant_id','tenant-1']]);
 calls.length=0;
 assert.equal((await L.loadLoyaltyStatus(db(RAW),'tenant-1')).categoryParents,undefined);
 assert.deepEqual(calls,[],'no category card, no query');
 const failing={rpc:async()=>({data:V2,error:null}),from:()=>({select:()=>({eq:async()=>({data:null,error:{message:'boom'}})})})};
 assert.equal((await L.loadLoyaltyStatus(failing,'t')).cards.length,4);
});

test('reward choice: one button per orderable reward; a single reward keeps the plain button', () => {
 const s=v2();
 const web=s.cards.find(c=>c.id==='web');
 assert.deepEqual(L.rewardChoices(web).map(p=>p.id),['cola','ayran'],'a sold-out choice is not offered');
 assert.deepEqual(L.redeemableCards(s,[]).map(c=>c.id),['web']);
 assert.deepEqual(L.redeemableCards(s,[],()=>false),[],'nothing to order, nothing to redeem');
 const html=renderToStaticMarkup(h(V.LoyaltyPanel,{status:s,redeemable:[web],onRedeem:()=>{}}));
 assert.match(html,/Wähle deine Prämie:/);
 assert.match(html,/1× COLA GRATIS/);
 assert.match(html,/1× AYRAN GRATIS/);
 assert.doesNotMatch(html,/WASSER GRATIS/);
 const single=renderToStaticMarkup(h(V.LoyaltyPanel,{status:s,redeemable:[web],orderable:id=>id==='cola',onRedeem:()=>{}}));
 assert.match(single,/PRÄMIE EINLÖSEN · 1× COLA GRATIS/);
 assert.doesNotMatch(single,/Wähle deine Prämie/);
 const chosen=[];
 const tree=V.LoyaltyPanel({status:s,redeemable:[web],onRedeem:(c,id)=>chosen.push([c.id,id])});
 const find=(node,out=[])=>{if(Array.isArray(node))node.forEach(n=>find(n,out));else if(node&&typeof node==='object'){if(node.type==='button')out.push(node);const kids=node.props?.children;if(kids!==undefined)find(kids,out);if(typeof node.type==='function')find(node.type(node.props),out)}return out};
 find(tree).find(b=>/AYRAN/.test(b.props.children)).props.onClick();
 assert.deepEqual(chosen,[['web','ayran']],'the chosen reward product goes into the cart');
});

test('panel 2.0: progress in the card unit, remaining, conditions, counting rule and terms link', () => {
 const html=renderToStaticMarkup(h(V.LoyaltyPanel,{status:v2(),extra:c=>c.id==='latte'?h('p',null,'EXTRA'):null}));
 assert.match(html,/<strong>7\/10<\/strong><span>Lieferungen<\/span>/);
 assert.match(html,/Noch 3 Lieferungen bis<\/span><span class="loyalty-badge">1× Menü XXL gratis/);
 assert.match(html,/nur Bestellungen vor 11:00 Uhr/);
 assert.match(html,/Für alle, die liefern lassen\./);
 assert.match(html,/ab 15,00 € Warenwert · höchstens 1 Bestellung pro Tag zählt/);
 assert.match(html,/Bestellungen an der Theke oder am Telefon zählen nicht\./);
 assert.match(html,/href="\/treueprogramm"[^>]*>Teilnahmebedingungen/);
 assert.equal((html.match(/EXTRA/g)??[]).length,1);
 const account=renderToStaticMarkup(h(V.LoyaltyPanel,{status:v2(),title:'MEINE STEMPELKARTEN'}));
 assert.match(account,/MEINE STEMPELKARTEN/);
 const checkoutGuest=renderToStaticMarkup(h(V.LoyaltyPanel,{status:{...v2(),signedIn:false},onAccount:()=>{}}));
 assert.match(checkoutGuest,/<button[^>]*>MIT KUNDENKONTO BESTELLEN<\/button>/);
 assert.match(checkoutGuest,/nur Bestellungen vor 11:00 Uhr/,'guests see the full conditions too');
});

test('stamp cards: progress ring with the progressbar values, an accent per card, the full card highlighted', () => {
 const html=renderToStaticMarkup(h(V.LoyaltyPanel,{status:v2()}));
 const rings=[...html.matchAll(/<div class="loyalty-ring" role="progressbar" aria-label="([^"]+)" aria-valuemin="0" aria-valuemax="(\d+)" aria-valuenow="(\d+)">/g)].map(m=>m.slice(1));
 assert.deepEqual(rings,[['Latte vor 11: 3 von 5 Stempeln','5','3'],['Liefer-Karte: 7 von 10 Lieferungen','10','7'],['Getränke-Karte: 0 von 25 Stempeln','25','0']]);
 assert.match(html,/class="loyalty-ring-arc"[^>]*pathLength="100" stroke-dasharray="60 100"/,'3 of 5 stamps fill 60 % of the ring');
 assert.match(html,/stroke-dasharray="70 100"/);
 assert.equal((html.match(/loyalty-ring-arc/g)??[]).length,2,'no arc without a stamp');
 assert.deepEqual([...html.matchAll(/class="loyalty-card[^"]*" data-accent="(\d)"/g)].map(m=>m[1]),['1','2','3','4'],'each card its own accent, in list order');
 assert.match(html,/<div class="loyalty-card is-full" data-accent="3"><div class="loyalty-card-head"><strong class="loyalty-card-name">Webshop-Karte<\/strong><span class="loyalty-full-badge" role="progressbar" aria-label="Webshop-Karte: 10 von 10 Bestellungen" aria-valuemin="0" aria-valuemax="10" aria-valuenow="10">VOLL!<\/span>/);
 assert.match(html,/Deine Prämie wartet: 1× Cola, Ayran oder Wasser nach Wahl gratis\./);
 assert.doesNotMatch(html,/style=|#[0-9a-f]{6}/i,'colours come from the theme, not the markup');
 assert.equal(V.accentIndex(0),1);assert.equal(V.accentIndex(3),4);assert.equal(V.accentIndex(4),1);
});

test('panel size: compact in the cart and the checkout, large in the account with the way to the cart for a full card', () => {
 assert.match(renderToStaticMarkup(h(V.LoyaltyPanel,{status:v2()})),/^<div class="loyalty-panel is-compact">/);
 let opened=0;
 const props={status:v2(),title:'MEINE STEMPELKARTEN',compact:false,onRedeemInCart:()=>opened++};
 const account=renderToStaticMarkup(h(V.LoyaltyPanel,props));
 assert.match(account,/^<div class="loyalty-panel is-large">/);
 assert.equal((account.match(/IM WARENKORB EINLÖSEN/g)??[]).length,1,'only the card whose reward is ready');
 assert.match(account,/Webshop-Karte[\s\S]*IM WARENKORB EINLÖSEN/);
 assert.doesNotMatch(renderToStaticMarkup(h(V.LoyaltyPanel,{...props,onRedeemInCart:undefined})),/EINLÖSEN/);
 const soldOut={...v2(),cards:v2().cards.map(c=>({...c,rewardProducts:c.rewardProducts.map(p=>({...p,available:false}))}))};
 assert.doesNotMatch(renderToStaticMarkup(h(V.LoyaltyPanel,{...props,status:soldOut})),/EINLÖSEN/,'no way to the cart when no reward can be ordered');
 const find=(node,out=[])=>{if(Array.isArray(node))node.forEach(n=>find(n,out));else if(node&&typeof node==='object'){if(node.type==='button')out.push(node);const kids=node.props?.children;if(kids!==undefined)find(kids,out);if(typeof node.type==='function')find(node.type(node.props),out)}return out};
 find(V.LoyaltyPanel(props)).find(b=>b.props.children==='IM WARENKORB EINLÖSEN').props.onClick();
 assert.equal(opened,1);
});

function cssRules(src,at=''){
 const rules=[],text=src.replace(/\/\*[\s\S]*?\*\//g,'');
 let i=0;
 while(i<text.length){
  const open=text.indexOf('{',i);
  if(open<0)break;
  let depth=1,j=open+1;
  for(;j<text.length&&depth;j++)depth+=text[j]==='{'?1:text[j]==='}'?-1:0;
  const prelude=text.slice(i,open).trim().replace(/\s+/g,' '),body=text.slice(open+1,j-1);
  if(prelude.startsWith('@'))rules.push(...cssRules(body,prelude));
  else rules.push({at,selector:prelude,decls:new Map(body.split(';').map(d=>d.trim()).filter(Boolean).map(d=>{const k=d.indexOf(':');return[d.slice(0,k).trim(),d.slice(k+1).trim()];}))});
  i=j;
 }
 return rules;
}

test('theme tokens: every stamp-card colour is a variable of the papier and the mint theme', () => {
 const rules=f=>cssRules(readFileSync(new URL(`../src/${f}`,import.meta.url),'utf8'));
 const root=(f,selector)=>{
  const found=rules(f).filter(r=>!r.at&&r.selector===selector);
  assert.equal(found.length,1,`${f} has one top-level ${selector} rule`);
  return found[0].decls;
 };
 const values=rules('loyalty.css').flatMap(r=>[...r.decls.values()]);
 const used=[...new Set(values.flatMap(v=>[...v.matchAll(/var\((--loyalty-[a-z0-9-]+)\)/g)].map(m=>m[1])))];
 assert.ok(used.length>=20);
 const papier=root('shop-v2.css',':root'),mint=root('themes/mint.css',':root[data-shop-theme="mint"]');
 for(const token of used){
  assert.ok(papier.has(token),`papier defines ${token}`);
  assert.ok(mint.has(token),`mint defines ${token}`);
 }
 for(const v of values)assert.doesNotMatch(v,/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\(/i,`no fixed colour in the stamp-card rules: ${v}`);
 assert.equal(papier.get('--loyalty-accent-1'),'var(--red)');
 assert.equal(papier.get('--loyalty-accent-2'),'var(--indigo)');
 assert.equal(papier.get('--loyalty-badge-bg-1').toLowerCase(),'#f5a300');
 assert.equal(papier.get('--loyalty-edge'),'6px');
 assert.equal(mint.get('--loyalty-accent-1').toLowerCase(),'#cc2a41');
 assert.equal(mint.get('--loyalty-accent-2').toLowerCase(),'#1f9e7a');
 assert.equal(mint.get('--loyalty-ring-cap'),'round');
});

test('terms page: the draft terms and privacy section without operator notes; the restaurant text replaces the terms', () => {
 const draft=renderToStaticMarkup(h(V.LoyaltyTerms,{status:v2()}));
 assert.doesNotMatch(draft,/ENTWURF|rechtlich prüfen|Datenschutzerklärung des Restaurants|loyalty-draft/,'the legal-review reminder is for the restaurant, shown in the admin only');
 assert.match(draft,/Teilnahmebedingungen/);
 assert.match(draft,/nicht übertragbar/);
 assert.match(draft,/mindestens 4 Wochen vorher/);
 assert.match(draft,/gratis, Extras und Liefergebühr wie üblich/);
 assert.match(draft,/Datenschutz im Treueprogramm/);
 assert.match(draft,/Art\. 6 Abs\. 1 lit\. b DSGVO/);
 assert.match(draft,/keine Ranglisten/);
 assert.match(draft,/10 Lieferungen = 1× Menü XXL gratis/);
 assert.match(draft,/nur Bestellungen vor 11:00 Uhr/);
 const own=renderToStaticMarkup(h(V.LoyaltyTerms,{status:{...v2(),termsText:'Zeile <b>1</b>\n\nZeile 2'}}));
 assert.match(own,/<p>Zeile &lt;b&gt;1&lt;\/b&gt;<\/p><p>Zeile 2<\/p>/,'the restaurant text is plain text');
 assert.doesNotMatch(own,/ENTWURF/);
 assert.match(own,/Datenschutz im Treueprogramm/,'the privacy section stays');
 assert.doesNotMatch(draft,/Derzeit gibt es keine aktive Karte/);
});

test('terms page: without an active card only a short note, the drafts stay hidden until a card is on', () => {
 for(const termsText of [null,'Eigene Bedingungen']){
  const soon=renderToStaticMarkup(h(V.LoyaltyTerms,{status:{signedIn:false,termsText,cards:[]}}));
  assert.match(soon,/<h1>Treueprogramm<\/h1>/);
  assert.match(soon,/Unser Treueprogramm startet bald\./);
  assert.doesNotMatch(soon,/ENTWURF|Teilnahmebedingungen|Datenschutz|DSGVO|nicht übertragbar|Eigene Bedingungen|Aktuelle Karten|keine aktive Karte/);
 }
 const on=renderToStaticMarkup(h(V.LoyaltyTerms,{status:v2()}));
 assert.match(on,/Teilnahmebedingungen/);
 assert.match(on,/Datenschutz im Treueprogramm/);
 assert.doesNotMatch(on,/startet bald/);
});

test('no alcohol in the shop texts and templates of the programme', () => {
 const rendered=[
  renderToStaticMarkup(h(V.LoyaltyTerms,{status:v2()})),
  renderToStaticMarkup(h(V.LoyaltyPanel,{status:v2()})),
  renderToStaticMarkup(h(V.LoyaltyPanel,{status:{...v2(),signedIn:false}})),
 ].join('\n');
 assert.doesNotMatch(rendered,/alkohol|\bbier|\bwein|schnaps|spirituos|likör|\bsekt\b|cocktail/i);
});
