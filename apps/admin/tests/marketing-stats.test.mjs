// Marketing statistics in the admin (apps/admin/src/marketingStatsModel.ts, docs/MARKETING_STATISTIKEN.md): the page asks
// the read-only RPC with exactly the documented payload, checks the range like the database, reads the answer defensively
// and words the numbers in German. Mocked RPC client; no network. The RPC itself is tested in supabase/tests/marketing_stats.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

process.env.TZ='Europe/Berlin';
const M=await loadModule('../src/marketingStatsModel.ts');
const R=await loadModule('../src/roleModel.ts');

const REFERRALS={claimed:3,pending:1,qualified:2,rewarded:1,held:1,rewardsRedeemed:1,refused:2,revoked:0,cancelled:0,fraud:0};
const ANSWER={range:{from:'2026-10-01',to:'2026-10-24',timeZone:'Europe/Berlin'},
 totals:{orders:4,revenueCents:6075,discountedOrders:2,discountedRevenueCents:2825,uses:2,couponUses:1,discountCents:675,deliveryDiscountCents:0},
 promotions:[{promotionId:'p2',name:'5 € Willkommen',publicLabel:'5 € Willkommen',trigger:'coupon',type:'amount_off',isActive:true,uses:1,revenueCents:1250,discountCents:500,deliveryDiscountCents:0},
  {promotionId:'p1',name:'Herbst',publicLabel:'10 % Herbstrabatt',trigger:'automatic',type:'percent_off',isActive:false,uses:1,revenueCents:1575,discountCents:175,deliveryDiscountCents:0}],
 coupons:[{codeId:'c1',code:'FUENF',promotionId:'p2',promotionName:'5 € Willkommen',uses:1,revenueCents:1250,discountCents:500}],
 upselling:{shown:4,accepted:2,extraCents:600,rules:[{ruleId:'r0',name:'Zum Menü machen',step:'product',isActive:true,shown:1,accepted:1,extraCents:400},
  {ruleId:'r1',name:'Ayran dazu',step:'add',isActive:true,shown:3,accepted:1,extraCents:200}]},
 referrals:REFERRALS};
const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return answer}}};

test('load: one call of get_marketing_stats_v1 with tenant and range; the answer is read as sent',async()=>{
 const db=client({data:ANSWER,error:null});
 const s=await M.loadMarketingStats(db,'t1',{from:'2026-10-01',to:'2026-10-24'});
 assert.deepEqual(db.calls,[['get_marketing_stats_v1',{p_tenant_id:'t1',p_from:'2026-10-01',p_to:'2026-10-24'}]]);
 assert.deepEqual(s,ANSWER);
});

test('load: refusals in German',async()=>{
 const fail=error=>M.loadMarketingStats(client({data:null,error}),'t1',{from:'2026-10-01',to:'2026-10-24'});
 await assert.rejects(fail({code:'42501',message:'not authorized'}),/Nur Inhaber und Admins/);
 await assert.rejects(fail({code:'22023',message:'invalid range'}),/Zeitraum ist ungültig/);
 await assert.rejects(fail({code:'XX000',message:'boom'}),/konnten nicht geladen werden/);
});

test('answer: malformed rows are dropped, numbers default to 0, a newer promotion type is kept, referral trigger is kept, no answer is empty',()=>{
 const s=M.toMarketingStats({...ANSWER,promotions:[...ANSWER.promotions,{name:'ohne id'},{...ANSWER.promotions[0],promotionId:'x',trigger:'referral'},
   {...ANSWER.promotions[0],promotionId:'y',trigger:'partner'},
   {...ANSWER.promotions[0],promotionId:'bx',type:'buy_x_get_y',uses:-2,revenueCents:'9'}],
  coupons:[{code:'OHNE'}],upselling:{...ANSWER.upselling,rules:[{ruleId:'z',step:'banner'}]},
  referrals:{claimed:2,pending:-1,qualified:'9',unknown:3}},{from:'2026-10-01',to:'2026-10-24'});
 assert.deepEqual(s.promotions.map(p=>p.promotionId),['p2','p1','x','bx']);
 assert.equal(s.promotions[2].trigger,'referral');
 assert.equal(s.promotions[3].type,'buy_x_get_y');assert.equal(s.promotions[3].uses,0);assert.equal(s.promotions[3].revenueCents,0);
 assert.deepEqual(s.coupons,[]);assert.deepEqual(s.upselling.rules,[]);
 assert.deepEqual(s.referrals,{...M.emptyReferralFunnel(),claimed:2});
 const empty=M.toMarketingStats(null,{from:'2026-10-01',to:'2026-10-02'});
 assert.deepEqual(empty.range,{from:'2026-10-01',to:'2026-10-02',timeZone:''});
 assert.deepEqual(empty.totals,{orders:0,revenueCents:0,discountedOrders:0,discountedRevenueCents:0,uses:0,couponUses:0,discountCents:0,deliveryDiscountCents:0});
 assert.deepEqual([empty.promotions,empty.coupons,empty.upselling,empty.referrals],[[],[],{shown:0,accepted:0,extraCents:0,rules:[]},M.emptyReferralFunnel()]);
});

test('presets on the device calendar: today, 7 and 30 days with today, this month, last month (also across a year)',()=>{
 const now=new Date(2026,9,24,23,30);
 assert.deepEqual(M.presetRange('today',now),{from:'2026-10-24',to:'2026-10-24'});
 assert.deepEqual(M.presetRange('7d',now),{from:'2026-10-18',to:'2026-10-24'});
 assert.deepEqual(M.presetRange('30d',now),{from:'2026-09-25',to:'2026-10-24'});
 assert.deepEqual(M.presetRange('month',now),{from:'2026-10-01',to:'2026-10-24'});
 assert.deepEqual(M.presetRange('lastMonth',now),{from:'2026-09-01',to:'2026-09-30'});
 assert.deepEqual(M.presetRange('lastMonth',new Date(2027,0,5)),{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(M.presetRange('custom',now,{from:'2026-01-01',to:'2026-01-31'}),{from:'2026-01-01',to:'2026-01-31'});
 assert.deepEqual(M.RANGE_PRESETS.map(p=>p.label),['Heute','7 Tage','30 Tage','Dieser Monat','Letzter Monat','Zeitraum']);
});

test('range check like get_marketing_stats_v1: both days, from not after to, at most 366 days',()=>{
 assert.equal(M.rangeProblem({from:'2026-10-01',to:'2026-10-24'}),null);
 assert.equal(M.rangeProblem({from:'',to:'2026-10-24'}),'Bitte Anfang und Ende des Zeitraums wählen.');
 assert.equal(M.rangeProblem({from:'2026-02-30',to:'2026-03-01'}),'Bitte Anfang und Ende des Zeitraums wählen.');
 assert.equal(M.rangeProblem({from:'2026-10-25',to:'2026-10-24'}),'Der Anfang liegt nach dem Ende.');
 assert.equal(M.rangeProblem({from:'2024-01-01',to:'2024-12-31'}),null,'366 days');
 assert.equal(M.rangeProblem({from:'2025-01-01',to:'2026-01-02'}),'Höchstens 366 Tage auf einmal.');
});

test('texts: range, kind, uses with average, discount, upselling per rule',()=>{
 assert.equal(M.rangeText({from:'2026-10-24',to:'2026-10-24'}),'24.10.2026');
 assert.equal(M.rangeText({from:'2026-10-01',to:'2026-10-24'}),'01.10. – 24.10.2026');
 assert.equal(M.rangeText({from:'2025-12-01',to:'2026-01-31'}),'01.12.2025 – 31.01.2026');
 assert.equal(M.promotionKind(ANSWER.promotions[0]),'Coupon · Fester Betrag');
 assert.equal(M.promotionKind(ANSWER.promotions[1]),'Aktion · Prozent-Rabatt · ausgeschaltet');
 assert.equal(M.promotionKind({trigger:'automatic',type:'buy_x_get_y',isActive:true}),'Aktion · Kaufe X – bekomme Y gratis');
 assert.equal(M.promotionKind({trigger:'referral',type:'amount_off',isActive:true}),'Empfehlung · Fester Betrag');
 assert.equal(M.promotionKind({trigger:'automatic',type:'stamp_bonus',isActive:true}),'Aktion · stamp_bonus');
 assert.equal(M.referralFunnelActive(REFERRALS),true);
 assert.equal(M.referralFunnelActive(M.emptyReferralFunnel()),false);
 assert.equal(M.usesStatsText({uses:3,revenueCents:4500}),'3× eingelöst · 45,00 € Umsatz · Ø 15,00 €');
 assert.equal(M.usesStatsText({uses:0,revenueCents:0}),'0× eingelöst · 0,00 € Umsatz');
 assert.equal(M.discountText({discountCents:750,deliveryDiscountCents:250}),'−7,50 € (davon 2,50 € Lieferung)');
 assert.equal(M.discountText({discountCents:500}),'−5,00 €');
 assert.equal(M.upsellStatsText(ANSWER.upselling.rules[1]),'Beim Hinzufügen · 3× angezeigt · 1× angenommen (33 %) · 2,00 € Mehrumsatz');
 assert.equal(M.upsellStatsText({step:'cart',shown:0,accepted:0,extraCents:0}),'Im Warenkorb · 0× angezeigt · 0× angenommen · 0,00 € Mehrumsatz');
 assert.equal(M.percentText(1,4),'25 %');assert.equal(M.percentText(0,0),null);
});

test('buy X get Y: the promotion rows of the reward types, in the order of the answer',()=>{
 const rows=[{...ANSWER.promotions[0],promotionId:'bx',type:'buy_x_get_y'},ANSWER.promotions[1],{...ANSWER.promotions[0],promotionId:'fp',type:'free_product',trigger:'automatic'}];
 assert.deepEqual(M.rewardPromotions({promotions:rows}).map(p=>p.promotionId),['bx','fp']);
 assert.deepEqual(M.rewardPromotions(ANSWER),[]);
});

test('roles: Statistiken is for owners and admins, next to Aktionen / Coupons and Upselling',()=>{
 for(const role of ['owner','admin'])assert.ok(R.viewsForRole(role).includes('statistics'),role);
 for(const role of ['staff','cashier','kitchen','driver'])assert.ok(!R.viewsForRole(role).includes('statistics'),role);
 const owner=R.viewsForRole('owner');
 assert.equal(owner.indexOf('statistics'),owner.indexOf('upselling')+1);
});

// Werbe-Tracking (docs/WERBE_TRACKING.md, steps 3 and 4): banner decisions and server purchase events, aggregates only;
// Google Ads among the vendors allowed, without server purchase events.
const ADS={active:true,decisions:{grant:4,deny:1,change:2,withdraw:1},visitors:5,allowed:{any:3,meta:3,tiktok:1,google_ads:2,google_analytics:1},
 purchases:[{provider:'meta',sent:12,test:2,waiting:1,skipped:3,failed:1},{provider:'tiktok',sent:4,test:0,waiting:0,skipped:0,failed:0}]};

test('werbe-tracking: one call of get_tracking_consent_stats_v1 with tenant, range and source; read defensively',async()=>{
 const db=client({data:ADS,error:null});
 const s=await M.loadAdTrackingStats(db,'t1',{from:'2026-10-01',to:'2026-10-24'});
 assert.deepEqual(db.calls,[['get_tracking_consent_stats_v1',{p_tenant_id:'t1',p_from:'2026-10-01',p_to:'2026-10-24',p_source:'admin_ui'}]]);
 assert.deepEqual(s,ADS);
 await assert.rejects(M.loadAdTrackingStats(client({data:null,error:{code:'42501'}}),'t1',{from:'2026-10-01',to:'2026-10-24'}),/Nur Inhaber und Admins/);
 const odd=M.toAdTrackingStats({active:'yes',decisions:{grant:-1},visitors:'5',purchases:[{provider:'google_ads',sent:1},{provider:'meta',sent:2}]});
 assert.deepEqual(odd,{active:false,decisions:{grant:0,deny:0,change:0,withdraw:0},visitors:0,allowed:{any:0,meta:0,tiktok:0,google_ads:0,google_analytics:0},
  purchases:[{provider:'meta',sent:2,test:0,waiting:0,skipped:0,failed:0}]});
 assert.equal(M.adTrackingVisible(M.toAdTrackingStats(null)),false,'no channel, no numbers: no block');
 assert.equal(M.adTrackingVisible({...M.toAdTrackingStats(null),visitors:1}),true,'history of a channel switched off later');
});

test('werbe-tracking texts: zero parts left out',()=>{
 assert.equal(M.adPurchaseText(ADS.purchases[0]),'12 gesendet · 2 Test · 1 wartet · 3 nicht gesendet · 1 abgelehnt');
 assert.equal(M.adPurchaseText(ADS.purchases[1]),'4 gesendet');
 assert.equal(M.adPurchaseText({provider:'meta',sent:0,test:0,waiting:2,skipped:0,failed:0}),'0 gesendet · 2 warten');
});

// Treueprogramm (docs/TREUEPROGRAMM.md "Treuekosten", migration 202610300701): rewards at their cost snapshot, open
// claims, the redemption rate of 12 months, the loyalty revenue and the coverage light; aggregates only.
const LOYALTY={active:true,redeemed:3,costCents:1100,withoutCost:1,cards:[{cardId:'k1',name:'Köfte-Karte',isActive:true,redeemed:3,costCents:1100}],
 plannedCostCents:1208.5,plannedRedemptionRate:0.8,openClaims:{rewards:2,fractions:0.7,costCents:648,withoutCost:1.4},redemptionRate:{redeemed:2,open:2.7,rate:0.4255},
 loyaltyRevenueCents:1050.25,coverage:{ratio:0.9548,light:'yellow'}};

test('treueprogramm: one call of get_loyalty_cost_stats_v1 with tenant and range; read defensively',async()=>{
 const db=client({data:LOYALTY,error:null});
 const s=await M.loadLoyaltyCostStats(db,'t1',{from:'2026-10-01',to:'2026-10-24'});
 assert.deepEqual(db.calls,[['get_loyalty_cost_stats_v1',{p_tenant_id:'t1',p_from:'2026-10-01',p_to:'2026-10-24'}]]);
 assert.deepEqual(s,LOYALTY);
 await assert.rejects(M.loadLoyaltyCostStats(client({data:null,error:{code:'42501'}}),'t1',{from:'2026-10-01',to:'2026-10-24'}),/Nur Inhaber und Admins/);
 const odd=M.toLoyaltyCostStats({active:'yes',redeemed:-1,costCents:'5',cards:[{name:'ohne id'}],coverage:{ratio:'1',light:'blue'},redemptionRate:{rate:null}});
 assert.deepEqual(odd,{active:false,redeemed:0,costCents:0,withoutCost:0,cards:[],plannedCostCents:0,plannedRedemptionRate:null,
  openClaims:{rewards:0,fractions:0,costCents:0,withoutCost:0},redemptionRate:{redeemed:0,open:0,rate:null},loyaltyRevenueCents:0,coverage:{ratio:null,light:'none'}});
 assert.equal(M.loyaltyStatsVisible(M.toLoyaltyCostStats(null)),false,'no card, no rewards: no block');
 assert.equal(M.loyaltyStatsVisible({...M.toLoyaltyCostStats(null),redeemed:1}),true,'rewards of a card deleted later');
});

test('treueprogramm texts: coverage light with the hint to adjust prices or thresholds, redemption rate against the plan',()=>{
 const s=M.toLoyaltyCostStats(LOYALTY);
 assert.equal(M.coverageText(s),'Knapp gedeckt (95 % der Treuekosten): Preise prüfen (Sortiment → Kalkulation, Preisvorschlag) oder Schwellen erhöhen.');
 assert.equal(M.coverageText({...s,coverage:{ratio:0.5,light:'red'}}),'Nicht gedeckt (50 % der Treuekosten): Preise anpassen (Sortiment → Kalkulation, Preisvorschlag) oder Schwellen erhöhen bzw. günstigere Prämien wählen.');
 assert.equal(M.coverageText({...s,coverage:{ratio:1.4,light:'green'}}),'Der Treueanteil in den Preisen deckt die Prämien (140 % der Treuekosten).');
 assert.equal(M.coverageText({...s,coverage:{ratio:null,light:'none'}}),'Im Zeitraum wurde keine Prämie mit Kosten eingelöst.');
 assert.deepEqual(Object.values(M.COVERAGE_LABELS),['Gedeckt','Knapp','Nicht gedeckt','Keine Kosten']);
 assert.equal(M.redemptionRateText(s),'q = 0,43 in 12 Monaten (Plan 0,80)');
 assert.equal(M.redemptionRateText({...s,redemptionRate:{redeemed:0,open:0,rate:null}}),'noch keine Prämie (Plan 0,80)');
});
