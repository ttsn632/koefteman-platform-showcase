// Usta in Angebote/Rabatte, Treueprogramm and Liefergebiet (src/promotions.ts, loyalty.ts, delivery.ts on ustaChange.ts)
// with a fake model: what the reads show the model (aggregates, numbers instead of ids, no customer, no terms text), the
// cards a proposal becomes (the usta_* call with the "Vorher" the database compares), what is refused before a card
// (referral offers, used offers deleted, a customer's stamps, radius), read access without cards, the gate errors.
// Synthetic data; a fixed clock; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const promotions=await load('promotions.ts'),loyalty=await load('loyalty.ts'),delivery=await load('delivery.ts'),change=await load('ustaChange.ts');

// Wednesday, 02.12.2026, 10:00 in Berlin.
const NOW=new Date('2026-12-02T09:00:00Z');
const id=(kind,n)=>`${kind}0000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function fakeModel(steps){
 const calls=[];let i=0;
 return {calls,model:{model:'fake:change',async complete(input){calls.push(structuredClone(input));const s=typeof steps[i]==='function'?steps[i](input):steps[i];i++;
  return {model:'fake:change',inputTokens:100,outputTokens:20,text:'',toolCalls:[],...(s??{text:'Fertig.'})}}}};
}
const usage=()=>({records:[],async allow(){return true},async record(r){this.records.push(r)}});
const tool=(name,input,n=1)=>({toolCalls:[{id:`t${n}`,name,input}]});
// Several tools in one model call (at most MAX_CHANGE_READS), answered in order.
const tools=(...list)=>({toolCalls:list.map(([name,input],i)=>({id:`m${i+1}`,name,input}))});
const parsed=t=>{try{return JSON.parse(t)}catch{return t}};
const results=call=>call.messages.at(-1).toolResults.map(r=>({...r,data:parsed(r.content)}));
async function ask(answer,read,steps,{access='propose',question='Frage'}={}){
 const model=fakeModel(steps);let reads=0;
 const result=await answer({question,access,read:async()=>{reads++;return typeof read==='function'?read():structuredClone(read)},model:model.model,usage:usage(),now:()=>NOW});
 return {result,model,reads};
}

// ---------------------------------------------------------------------------------------------
// Fixtures (what usta_*_read_v1 answer), plus fields the shaping must drop if the database ever returned them
// ---------------------------------------------------------------------------------------------
const leak={customerId:id('c',1),email:'erika@example.invalid',orderNumber:4711};
const catalog={products:[{id:id('a',1),name:'Köfte-Teller',categoryId:id('b',1),priceCents:1290,archived:false},{id:id('a',2),name:'Ayran',categoryId:id('b',2),priceCents:250,archived:false}],
 categories:[{id:id('b',1),name:'Hauptgerichte',parentId:null},{id:id('b',2),name:'Getränke',parentId:null}]};
const snapshot=over=>({name:'Mittag 10 %',publicLabel:'10 % Mittag',trigger:'automatic',type:'percent_off',percent:10,amountCents:null,minOrderCents:1500,
 startsAt:'2026-11-01T00:00:00+00:00',endsAt:null,orderTypes:['pickup','delivery'],audience:'all',newCustomerDays:null,bundleRule:'exclude',isCombinable:false,
 usageLimitTotal:null,usageLimitPerCustomer:null,isActive:true,priority:null,buyQuantity:null,getQuantity:null,rewardPercent:null,repeatable:false,requiresAccount:null,
 targets:[{productId:id('a',1),categoryId:null,exclude:false,role:'qualifier'}],...over});
const offersRead={serverTime:NOW.toISOString(),timeZone:'Europe/Berlin',catalog,promotions:[
 {id:id('d',1),...snapshot(),uses:12,uses30:5,discountCents:1548,deletable:false,referral:false,codes:[],...leak},
 {id:id('d',2),...snapshot({name:'Sommer-Coupon',publicLabel:'SOMMER5',trigger:'coupon',type:'amount_off',percent:null,amountCents:500,targets:[],isActive:false}),
  uses:0,uses30:0,discountCents:0,deletable:true,referral:false,codes:[{id:id('e',1),code:'SOMMER5',uses:0,maxUses:null,isActive:true}]},
 {id:id('d',3),...snapshot({name:'Freunde werben',publicLabel:'Empfehlung',trigger:'coupon',type:'amount_off',percent:null,amountCents:300,targets:[]}),
  uses:3,uses30:1,discountCents:900,deletable:false,referral:true,codes:[]},
]};

test('offers: the model sees offers by number with rules, status and usage sums; never an id, a customer or an order',async()=>{
 const {result,model}=await ask(promotions.answerPromotionsQuestion,offersRead,[tool('offers',{filter:'all'}),{text:'## Angebote\nLäuft: **Mittag 10 %**'}]);
 assert.equal(result.ok,true);
 assert.deepEqual(result.proposals,[]);
 assert.deepEqual(model.calls[0].tools.map(t=>t.name),['offers','catalog_search','propose_offer','propose_offer_status','propose_offer_delete']);
 const [r]=results(model.calls[1]);
 assert.equal(r.data.anzahl,3);
 const [a1,a2,a3]=r.data.angebote;
 assert.deepEqual([a1.nr,a1.status,a1.rabatt,a1.giltFür,a1.einlösungen,a1.einlösungenLetzte30Tage,a1.rabattGesamt,a1.mindestbestellwert],
  ['A1','Läuft','−10 %','nur Köfte-Teller',12,5,'15,48 €','15,00 €']);
 assert.equal(a2.status,'Aus (pausiert)');assert.deepEqual(a2.codes,[{code:'SOMMER5',einlösungen:0,aktiv:true}]);assert.equal(a2.löschbar,true);
 assert.match(a3.empfehlungsprogramm,/Empfehlungen/);assert.equal(a3.löschbar,false);
 const all=JSON.stringify(model.calls);
 for(const x of [id('d',1),id('a',1),id('e',1),'erika@example.invalid','4711','customerId'])assert.ok(!all.includes(x),`not to the model: ${x}`);
});

test('read access: no propose tools, and a proposal never comes back',async()=>{
 const {result,model}=await ask(promotions.answerPromotionsQuestion,offersRead,[tool('propose_offer_status',{offer:'A1',action:'pause'}),{text:'Inhaber oder Admin ändern das.'}],{access:'read'});
 assert.deepEqual(model.calls[0].tools.map(t=>t.name),['offers','catalog_search']);
 assert.equal(results(model.calls[1])[0].isError,true);
 assert.equal(result.ok,true);assert.deepEqual(result.proposals,[]);
});

test('a new offer: "Montag 10 % auf Köfte" becomes a card with usta_save_promotion_v1, no id, no "Vorher"; times in Berlin',async()=>{
 const {result,model}=await ask(promotions.answerPromotionsQuestion,offersRead,[tool('catalog_search',{query:'köfte'}),
  tool('propose_offer',{offer:'',name:'Köfte-Montag',label:'Montag −10 %',discount:'percent',value:'10',minOrder:'',startsAt:'2026-12-07',endsAt:'2026-12-07',
   orderTypes:'unchanged',appliesToMode:'only',appliesTo:['P1'],couponCode:'',limitTotal:'',limitPerCustomer:''},2),{text:'Der Vorschlag steht unten.'}]);
 assert.deepEqual(results(model.calls[1])[0].data.produkte[0],{nr:'P1',name:'Köfte-Teller',kategorie:'Hauptgerichte',preis:'12,90 €'});
 assert.equal(result.ok,true);
 const [p]=result.proposals;
 assert.equal(p.kind,'promotion.create');assert.equal(p.title,'Neues Angebot');assert.equal(p.call.fn,'usta_save_promotion_v1');
 const {p_promotion:offer,p_expected,p_code}=p.call.args;
 assert.equal(p_expected,null);assert.equal(p_code,null);assert.equal(offer.id,null);
 assert.deepEqual([offer.name,offer.publicLabel,offer.type,offer.percent,offer.trigger,offer.startsAt,offer.endsAt],
  ['Köfte-Montag','Montag −10 %','percent_off',10,'automatic','2026-12-06T23:00:00.000Z','2026-12-07T22:59:00.000Z']);
 assert.deepEqual(offer.targets,[{productId:id('a',1),categoryId:null,exclude:false,role:'qualifier'}]);
 assert.deepEqual(Object.keys(offer).sort(),['id',...promotions.PROMOTION_SNAPSHOT_KEYS].sort());
 assert.ok(p.rows.some(r=>r.label==='Rabatt'&&r.after==='−10 %'));
 assert.ok(p.rows.some(r=>r.label==='Gilt für'&&r.after==='nur Köfte-Teller'));
});

test('a new coupon carries its first code; a code that exists or a code on an existing offer is refused',async()=>{
 const {result,model}=await ask(promotions.answerPromotionsQuestion,offersRead,[
  tool('propose_offer',{offer:'',name:'Winter',label:'WINTER3',discount:'amount',value:'3,00',minOrder:'20',startsAt:'',endsAt:'',orderTypes:'both',appliesToMode:'unchanged',appliesTo:[],couponCode:'sommer5',limitTotal:'',limitPerCustomer:'1'}),
  tool('propose_offer',{offer:'A1',name:'',label:'',discount:'unchanged',value:'',minOrder:'',startsAt:'',endsAt:'',orderTypes:'unchanged',appliesToMode:'unchanged',appliesTo:[],couponCode:'NEU1',limitTotal:'',limitPerCustomer:''},2),
  tool('propose_offer',{offer:'',name:'Winter',label:'WINTER3',discount:'amount',value:'3,00',minOrder:'20',startsAt:'',endsAt:'',orderTypes:'both',appliesToMode:'unchanged',appliesTo:[],couponCode:'winter 3',limitTotal:'',limitPerCustomer:'1'},3),
  {text:'Karte steht.'}]);
 assert.match(results(model.calls[1])[0].data,/SOMMER5 gibt es schon/);
 assert.match(results(model.calls[2])[0].data,/Aktionen & Coupons/);
 const [p]=result.proposals;
 assert.equal(p.title,'Neuer Coupon');assert.equal(p.call.args.p_code,'WINTER3');
 assert.deepEqual([p.call.args.p_promotion.trigger,p.call.args.p_promotion.amountCents,p.call.args.p_promotion.minOrderCents,p.call.args.p_promotion.usageLimitPerCustomer,p.call.args.p_promotion.requiresAccount],['coupon',300,2000,1,false]);
 assert.ok(p.rows.some(r=>r.label==='Code'&&r.after==='WINTER3'));
});

test('change, pause, end and delete: the "Vorher" snapshot goes with the call; referral and used offers stay as they are',async()=>{
 const none={name:'',label:'',discount:'unchanged',value:'',minOrder:'',startsAt:'',endsAt:'',orderTypes:'unchanged',appliesToMode:'unchanged',appliesTo:[],couponCode:'',limitTotal:'',limitPerCustomer:''};
 const {result,model}=await ask(promotions.answerPromotionsQuestion,offersRead,[
  tools(['propose_offer',{...none,offer:'A3',name:'X'}],['propose_offer_delete',{offer:'A1'}],['propose_offer',{...none,offer:'A1',discount:'percent',value:'15',minOrder:'0'}]),
  tools(['propose_offer_status',{offer:'A2',action:'resume'}],['propose_offer_delete',{offer:'A2'}]),
  {text:'Zwei Karten.'}]);
 const [referral,used]=results(model.calls[1]);
 assert.match(referral.data,/Empfehlungsprogramm/);
 assert.match(used.data,/pausieren oder zu beenden/);
 assert.match(results(model.calls[2])[1].data,/schon einen Vorschlag/,'one card per offer and answer');
 const [update,resume]=result.proposals;
 assert.equal(result.proposals.length,2);
 assert.equal(update.kind,'promotion.update');
 assert.deepEqual(update.call.args.p_expected,snapshot());
 assert.equal(update.call.args.p_promotion.id,id('d',1));assert.equal(update.call.args.p_promotion.percent,15);assert.equal(update.call.args.p_promotion.minOrderCents,0);
 assert.deepEqual(update.rows,[{label:'Rabatt',before:'−10 %',after:'−15 %'},{label:'Mindestbestellwert',before:'15,00 €',after:'keiner'}]);
 assert.equal(resume.kind,'promotion.resume');assert.equal(resume.call.fn,'usta_set_promotion_active_v1');
 assert.deepEqual(resume.call.args,{p_promotion_id:id('d',2),p_active:true,
  p_expected:snapshot({name:'Sommer-Coupon',publicLabel:'SOMMER5',trigger:'coupon',type:'amount_off',percent:null,amountCents:500,targets:[],isActive:false})});
});

test('end now and delete (owner only): kinds and calls',async()=>{
 const {result}=await ask(promotions.answerPromotionsQuestion,offersRead,[tool('propose_offer_status',{offer:'A1',action:'end'}),tool('propose_offer_delete',{offer:'A2'},2),{text:'Zwei Karten.'}]);
 const [end,del]=result.proposals;
 assert.equal(end.kind,'promotion.end');assert.equal(end.call.args.p_promotion.endsAt,NOW.toISOString());
 assert.equal(del.kind,'promotion.delete');assert.ok(del.kind.endsWith('.delete'),'owner-only kind');
 assert.deepEqual(Object.keys(del.call.args),['p_promotion_id','p_expected']);
});

// ---------------------------------------------------------------------------------------------
// Treueprogramm
// ---------------------------------------------------------------------------------------------
const card=over=>({name:'Köfte-Karte',description:null,countUnit:'item',stampsRequired:10,rewardProductId:id('a',1),rewardChoiceProductIds:[],allProducts:false,
 qualifyingProductIds:[id('a',1)],qualifyingCategories:[],orderTypes:null,paymentMethods:null,minOrderCents:null,oneOrderPerDay:false,timeFrom:null,timeUntil:null,
 plannedUnitsPerMonth:null,isActive:true,...over});
const loyaltyRead={catalog,
 cards:[{id:id('f',1),createdAt:'2026-10-01T10:00:00Z',...card(),redeemed:7,collectors:42,openStamps:180,rewardsReady:3,redeemed30:2,...leak}],
 settings:{plannedRedemptionRate:0.8,costBudgetPercent:2,plannedNetRevenueCents:null,hasTerms:false,termsText:'Teilnahmebedingungen …'},
 totals:{members:42,redeemedTotal:7,redeemed30:2,rewardsReady:3},
 cost30:{costCents:1806,redeemed:2,plannedCostCents:2000,loyaltyRevenueCents:30000,coverage:'green',redemptionRate:0.5}};

test('loyalty: counts only, no customer, no terms text; plan values and costs as text',async()=>{
 const {result,model}=await ask(loyalty.answerLoyaltyQuestion,loyaltyRead,[tool('loyalty_program',{}),{text:'## Köfte-Karte\nSammeln: **42**'}]);
 assert.equal(result.ok,true);
 const [r]=results(model.calls[1]);
 const [l1]=r.data.karten;
 assert.deepEqual([l1.nr,l1.regel,l1.sammelndeKundenkonten,l1.offeneStempel,l1.prämienBereit,l1.eingelöstLetzte30Tage],['L1','10 Stempel = 1× Köfte-Teller gratis',42,180,3,2]);
 assert.deepEqual(r.data.planwerte,{'Einlösequote (Plan)':'80 %','Kostenbudget':'2 % vom Netto-Umsatz','Netto-Umsatz je Monat (Plan)':'nicht gesetzt'});
 assert.equal(r.data.teilnahmebedingungen,'noch Entwurf (kein eigener Text)');
 assert.equal(r.data.kostenLetzte30Tage.deckung,'gedeckt');
 const all=JSON.stringify(model.calls);
 for(const x of ['Teilnahmebedingungen …',id('f',1),id('a',1),'erika@example.invalid','customerId'])assert.ok(!all.includes(x),`not to the model: ${x}`);
 assert.deepEqual(model.calls[0].tools.map(t=>t.name),['loyalty_program','catalog_search','propose_stamp_card','propose_loyalty_plan']);
 assert.ok(!model.calls[0].tools.some(t=>/point|stamp_customer|punkte/i.test(t.name)),'no tool for a customer\'s stamps');
});

test('loyalty cards: a new card, a change with "Vorher"; plan values without the terms text',async()=>{
 const keep={name:'',description:'',stampsRequired:'',reward:'',countsMode:'unchanged',counts:[],countUnit:'unchanged',active:'unchanged'};
 const {result,model}=await ask(loyalty.answerLoyaltyQuestion,loyaltyRead,[
  tools(['propose_stamp_card',{...keep,card:'',name:'Ayran-Karte',stampsRequired:'8',reward:'P2',countsMode:'only',counts:['K2']}],
   ['propose_stamp_card',{...keep,card:'L1',stampsRequired:'1'}],
   ['propose_stamp_card',{...keep,card:'L1',stampsRequired:'8',countUnit:'order'}],
   ['propose_loyalty_plan',{redemptionRate:'0,7',budgetPercent:'',netRevenue:'25.000'}]),
  {text:'Drei Karten.'}]);
 assert.match(results(model.calls[1])[1].data,/2 bis 100/);
 const [created,changed,plan]=result.proposals;
 assert.equal(created.kind,'loyalty.card.create');assert.equal(created.call.args.p_expected,null);
 assert.deepEqual([created.call.args.p_card.rewardProductId,created.call.args.p_card.qualifyingCategories,created.call.args.p_card.stampsRequired],[id('a',2),[{categoryId:id('b',2),exclude:false}],8]);
 assert.equal(changed.kind,'loyalty.card.update');assert.deepEqual(changed.call.args.p_expected,card());
 assert.deepEqual(changed.rows,[{label:'Stempel bis Prämie',before:'10',after:'8'},{label:'Zählt',before:'je Stück ein Stempel',after:'je Bestellung ein Stempel'}]);
 assert.equal(plan.call.fn,'usta_save_loyalty_settings_v1');
 assert.deepEqual(plan.call.args,{p_settings:{plannedRedemptionRate:0.7,costBudgetPercent:2,plannedNetRevenueCents:2500000},p_expected:{plannedRedemptionRate:0.8,costBudgetPercent:2,plannedNetRevenueCents:null}});
 assert.ok(!JSON.stringify(result.proposals).includes('termsText'),'the terms text is never part of a card');
});

// ---------------------------------------------------------------------------------------------
// Liefergebiet
// ---------------------------------------------------------------------------------------------
const zone=(n,over)=>({id:id('9',n),name:`Zone ${n}`,delivery_fee_cents:250,minimum_order_cents:1500,is_active:true,sort_order:n,postal_codes:[],...over});
const deliveryRead={is_enabled:true,pickupMinutes:15,deliveryMinutes:40,zones:[zone(1,{name:'Mitte',postal_codes:['10115','10117']}),zone(2,{name:'Nord',delivery_fee_cents:350,postal_codes:['13347']})]};

test('delivery: zones by number with fees and postal codes; postal-code lists only, no radius',async()=>{
 const {model}=await ask(delivery.answerDeliveryQuestion,deliveryRead,[tool('delivery_settings',{}),{text:'Ja, Mitte.'}]);
 const [r]=results(model.calls[1]);
 assert.deepEqual(r.data.liefergebiete[0],{nr:'Z1',name:'Mitte',liefergebühr:'2,50 €',mindestbestellwert:'15,00 €',aktiv:true,plz:['10115','10117'],anzahlPlz:2});
 assert.deepEqual(r.data.wartezeiten,{abholung:'ca. 15 Min.',lieferung:'ca. 40 Min.'});
 assert.match(model.calls[0].system,/Radius .* gibt es im Admin nicht/);
 assert.ok(!JSON.stringify(model.calls).includes(id('9',1)));
});

test('a zone change: fee, a postal code moving from another zone; the whole configuration with the snapshot as "Vorher"',async()=>{
 const {result}=await ask(delivery.answerDeliveryQuestion,deliveryRead,[
  tool('propose_delivery_zone',{zone:'Z1',name:'',fee:'3',minimum:'',active:'unchanged',addPostalCodes:['13347'],removePostalCodes:[]}),{text:'Karte.'}]);
 // 13347 is the last code of the active zone Nord: refused, nothing proposed.
 assert.deepEqual(result.proposals,[]);
 const ok=await ask(delivery.answerDeliveryQuestion,{...deliveryRead,zones:[deliveryRead.zones[0],zone(2,{name:'Nord',postal_codes:['13347','13349']})]},[
  tool('propose_delivery_zone',{zone:'Z1',name:'',fee:'3',minimum:'',active:'unchanged',addPostalCodes:[' 13347 '],removePostalCodes:['10117']}),
  tool('propose_wait_times',{pickupMinutes:'20',deliveryMinutes:''},2),{text:'Zwei Karten.'}]);
 const [z,w]=ok.result.proposals;
 assert.equal(z.kind,'delivery.settings');assert.equal(z.call.fn,'usta_save_delivery_settings_v1');
 const zones=z.call.args.p_settings.zones;
 assert.deepEqual(zones.map(x=>[x.name,x.delivery_fee_cents,x.postal_codes]),[['Mitte',300,['10115','13347']],['Nord',250,['13349']]]);
 assert.equal(z.call.args.p_expected.is_enabled,true);assert.equal(z.call.args.p_expected.zones.length,2);
 assert.ok(z.rows.some(r=>r.label==='Wechselt hierher'&&/13347 aus „Nord“/.test(r.before)));
 assert.equal(w.kind,'delivery.wait_times');
 assert.deepEqual(w.call.args,{p_pickup:20,p_delivery:40,p_expected:{pickupMinutes:15,deliveryMinutes:40}});
});

test('delivery: removing a zone is an owner-only card; one settings card per answer; the last active zone stays',async()=>{
 const {result,model}=await ask(delivery.answerDeliveryQuestion,deliveryRead,[tool('propose_delivery_zone_delete',{zone:'Z2'}),tool('propose_delivery_switch',{enabled:false},2),{text:'Karte.'}]);
 const [del]=result.proposals;
 assert.equal(result.proposals.length,1);
 assert.equal(del.kind,'delivery.zone.delete');
 assert.deepEqual(del.call.args.p_settings.zones.map(x=>x.name),['Mitte']);
 assert.match(results(model.calls[2])[0].data,/nur ein Vorschlag/);
 const last=await ask(delivery.answerDeliveryQuestion,{...deliveryRead,zones:[deliveryRead.zones[0]]},[tool('propose_delivery_zone_delete',{zone:'Z1'}),{text:'Geht nicht.'}]);
 assert.match(results(last.model.calls[1])[0].data,/letzte aktive/);
});

test('gates: the database closing the area ends the question with its code; a failed read is a tool error only',async()=>{
 const off=await ask(delivery.answerDeliveryQuestion,()=>{throw new change.ChangeReadError('agent_off')},[tool('delivery_settings',{}),{text:'x'}]);
 assert.deepEqual(off.result,{ok:false,code:'agent_off'});
 const down=await ask(delivery.answerDeliveryQuestion,()=>{throw new change.ChangeReadError('read_unavailable')},[tool('delivery_settings',{}),{text:'Gerade nicht lesbar.'}]);
 assert.equal(down.result.ok,true);
 assert.equal(results(down.model.calls[1])[0].isError,true);
 const empty=await ask(delivery.answerDeliveryQuestion,deliveryRead,[],{question:'  '});
 assert.deepEqual(empty.result,{ok:false,code:'invalid_question'});
});

test('parsing what the model writes: euros, whole numbers, moments in Berlin',()=>{
 assert.equal(change.parseEuro('2,50'),250);assert.equal(change.parseEuro('3 €'),300);assert.equal(change.parseEuro('2,555'),null);assert.equal(change.parseEuro(''),null);
 assert.equal(change.parseWhole('1.500'),1500);assert.equal(change.parseWhole('1,5'),null);
 assert.equal(change.parseMoment('2026-07-01 12:00','Europe/Berlin').toISOString(),'2026-07-01T10:00:00.000Z');
 assert.equal(change.parseMoment('2026-13-01','Europe/Berlin'),null);
});

test('the <zeit> block and offer times are in the restaurant\'s time zone from the read, not Berlin',async()=>{
 const {result,model}=await ask(promotions.answerPromotionsQuestion,{...offersRead,timeZone:'America/New_York'},[
  tool('propose_offer',{offer:'',name:'Wochenende',label:'Wochenende −10 %',discount:'percent',value:'10',minOrder:'',startsAt:'2026-12-06 12:00',endsAt:'2026-12-07',
   orderTypes:'unchanged',appliesToMode:'all',appliesTo:[],couponCode:'',limitTotal:'',limitPerCustomer:''}),{text:'Karte.'}]);
 const [p]=result.proposals;
 assert.deepEqual([p.call.args.p_promotion.startsAt,p.call.args.p_promotion.endsAt],['2026-12-06T17:00:00.000Z','2026-12-08T04:59:00.000Z']);
 assert.match(p.rows.find(r=>r.label==='Beginn').after,/12:00/);
 const zeit=JSON.parse(/<zeit>\n(.*)\n<\/zeit>/.exec(model.calls[0].messages.at(-1).content)[1]);
 assert.equal(zeit.heute,'2026-12-02');assert.match(zeit.jetzt,/04:00/);
 const tokyo=await ask(promotions.answerPromotionsQuestion,{...offersRead,timeZone:'Asia/Tokyo'},[{text:'Fertig.'}],{question:'Was läuft?'});
 assert.match(JSON.parse(/<zeit>\n(.*)\n<\/zeit>/.exec(tokyo.model.calls[0].messages.at(-1).content)[1]).jetzt,/18:00/);
});
