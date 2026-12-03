// Aktionen / Coupons in the admin (apps/admin/src/promotionModel.ts, docs/AKTIONEN_COUPONS.md): the page talks to the
// audited RPCs with exactly the documented payload, validates like the database, shows rules, status and uses, and
// explains refusals in German; the audit trail describes promotion and code changes. Mocked RPC client; no network. The
// RPCs themselves are tested in supabase/tests/promotion_admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

process.env.TZ='Europe/Berlin';
const M=await loadModule('../src/promotionModel.ts');
const R=await loadModule('../src/roleModel.ts');

const PROMO={id:'p1',name:'Herbst 10 %',publicLabel:'10 % Herbstrabatt',trigger:'automatic',type:'percent_off',percent:10,amountCents:null,minOrderCents:2000,
 startsAt:null,endsAt:'2026-12-31T23:00:00Z',orderTypes:['pickup','delivery'],audience:'all',newCustomerDays:null,bundleRule:'exclude',isCombinable:false,
 usageLimitTotal:null,usageLimitPerCustomer:null,isActive:true,targets:[{productId:null,categoryId:'drinks',exclude:false},{productId:'ayran',categoryId:null,exclude:true}],
 createdAt:'2026-10-24T08:00:00Z',updatedAt:'2026-10-24T08:00:00Z',uses:3,discountCents:450,deletable:false,codes:[]};
const COUPON={...PROMO,id:'p2',name:'Willkommen',publicLabel:'5 € Willkommen',trigger:'coupon',type:'amount_off',percent:null,amountCents:500,minOrderCents:0,
 endsAt:null,targets:[],audience:'new_customers',newCustomerDays:30,usageLimitPerCustomer:1,uses:1,discountCents:500,
 codes:[{id:'c1',code:'WILLKOMMEN',maxUses:100,isActive:true,uses:1,deletable:false,createdAt:'2026-10-24T08:00:00Z'}]};
const PRODUCTS=[{id:'ayran',name:'Ayran'},{id:'menu',name:'Köfte Menü'}];
const CATEGORIES=[{id:'drinks',name:'Getränke'}];
const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return answer}}};
const valid=(patch={})=>({...M.newPromotionForm('automatic'),name:'Herbst',publicLabel:'10 % Herbst',percent:'10',...patch});

test('state: promotions with codes from the RPC; malformed rows are dropped',()=>{
 const s=M.toPromotionState({canEdit:true,promotions:[PROMO,COUPON,{name:'ohne id'},{...PROMO,id:'x',type:'bogo'},{...PROMO,id:'y',trigger:'referral'}]});
 assert.equal(s.canEdit,true);
 assert.deepEqual(s.promotions.map(p=>p.id),['p1','p2']);
 assert.deepEqual(s.promotions[0].targets.map(t=>t.role),['qualifier','qualifier'],'targets without a role are qualifier rows');
 assert.deepEqual(s.promotions[1].codes,[COUPON.codes[0]]);
 assert.equal(s.promotions[0].percent,10);
 assert.deepEqual(M.toPromotionState(null),{canEdit:false,promotions:[]});
});

test('state: deletable comes from the server, not from the counting uses',()=>{
 const cancelledOnly={...COUPON,uses:0,discountCents:0,deletable:false,codes:[{...COUPON.codes[0],uses:0,deletable:false},{...COUPON.codes[0],id:'c2',code:'NEU',uses:0,deletable:true}]};
 const [used,fresh,missing]=M.toPromotionState({promotions:[cancelledOnly,{...PROMO,id:'p3',uses:0,deletable:true},{...PROMO,id:'p4',uses:0,deletable:undefined}]}).promotions;
 assert.equal(used.deletable,false);
 assert.deepEqual(used.codes.map(c=>c.deletable),[false,true]);
 assert.equal(fresh.deletable,true);
 assert.equal(missing.deletable,false);
});

test('form: a saved promotion round-trips into the exact save_promotion_v1 payload',async()=>{
 const form=M.promotionForm(M.toPromotionState({promotions:[PROMO]}).promotions[0]);
 assert.equal(form.minOrder,'20,00');
 assert.equal(form.endsAt,'2027-01-01T00:00');
 const db=client({data:{canEdit:true,promotions:[PROMO],savedId:'p1'},error:null});
 const saved=await M.savePromotion(db,'t1',form);
 assert.equal(saved.savedId,'p1');
 assert.deepEqual(db.calls,[['save_promotion_v1',{p_tenant_id:'t1',p_source:'admin_ui',p_promotion:{id:'p1',name:'Herbst 10 %',publicLabel:'10 % Herbstrabatt',
  trigger:'automatic',type:'percent_off',percent:10,amountCents:null,minOrderCents:2000,startsAt:null,endsAt:'2026-12-31T23:00:00.000Z',orderTypes:['pickup','delivery'],
  audience:'all',newCustomerDays:null,bundleRule:'exclude',isCombinable:false,usageLimitTotal:null,usageLimitPerCustomer:null,isActive:true,
  targets:[{categoryId:'drinks',exclude:false,role:'qualifier'},{productId:'ayran',exclude:true,role:'qualifier'}],
  buyQuantity:null,getQuantity:null,rewardPercent:null,repeatable:false,priority:0,requiresAccount:false}}]]);
});

test('payload: amounts in cents, decimal percent, free delivery without filters, new customers with days, limits as numbers',()=>{
 assert.deepEqual(M.promotionPayload(valid({type:'amount_off',amount:'5,50',percent:'7'})).amountCents,550);
 assert.equal(M.promotionPayload(valid({type:'amount_off',amount:'5,50'})).percent,null);
 assert.equal(M.promotionPayload(valid({percent:'12,5'})).percent,12.5);
 const free=M.promotionPayload(valid({type:'free_delivery',pickup:false,targets:[{productId:'ayran',categoryId:null,exclude:false}]}));
 assert.deepEqual([free.percent,free.amountCents,free.targets,free.orderTypes],[null,null,[],['delivery']]);
 const newbies=M.promotionPayload(valid({audience:'new_customers',newCustomerDays:'30',usageLimitTotal:'100',usageLimitPerCustomer:'1',startsAt:'2026-11-01T18:00'}));
 assert.deepEqual([newbies.newCustomerDays,newbies.usageLimitTotal,newbies.usageLimitPerCustomer,newbies.startsAt],[30,100,1,'2026-11-01T17:00:00.000Z']);
 assert.equal(M.promotionPayload(valid({audience:'all',newCustomerDays:'30'})).newCustomerDays,null);
 assert.equal(M.newPromotionForm('coupon').usageLimitPerCustomer,'1');
});

test('validation: the rules of save_promotion_v1 in German, the first code of a new coupon',()=>{
 const state={promotions:[M.toPromotionState({promotions:[COUPON]}).promotions[0]]};
 assert.equal(M.promotionProblem(valid(),state),null);
 const cases=[[{name:' '},/internen Namen/],[{publicLabel:''},/Bezeichnung/],[{percent:'0'},/Rabatt zwischen/],[{percent:'100,5'},/Rabatt zwischen/],[{percent:'1,234'},/Rabatt zwischen/],
  [{type:'amount_off',amount:''},/Rabattbetrag/],[{type:'amount_off',amount:'5,555'},/Rabattbetrag/],[{minOrder:'zwanzig'},/Mindestbestellwert/],
  [{startsAt:'2026-12-01T00:00',endsAt:'2026-11-01T00:00'},/nach dem Beginn/],[{pickup:false,delivery:false},/Abholung, Lieferung/],
  [{type:'free_delivery',delivery:false},/nur für Lieferungen/],[{audience:'new_customers',newCustomerDays:'0'},/Tagen/],[{usageLimitTotal:'1,5'},/Gesamtlimit/],
  [{usageLimitPerCustomer:'0'},/je Kunde/]];
 for(const [patch,pattern] of cases)assert.match(M.promotionProblem(valid(patch),state)??'',pattern,JSON.stringify(patch));
 assert.match(M.promotionProblem({...valid(),trigger:'coupon',firstCode:'ab'},state),/3 bis 40 Zeichen/);
 assert.match(M.promotionProblem({...valid(),trigger:'coupon',firstCode:'willkommen'},state),/WILLKOMMEN gibt es schon/);
 assert.equal(M.promotionProblem({...valid(),trigger:'coupon',firstCode:'sommer 10'},state),null);
 assert.match(M.promotionProblem({...M.promotionForm(state.promotions[0]),trigger:'automatic'},state),/bleibt ein Coupon/);
 assert.match(M.promotionProblem(valid(),{promotions:Array.from({length:200},()=>PROMO)}),/Höchstens 200/);
 assert.equal(M.codeProblem('WILLKOMMEN','',state,'c1'),null,'its own code');
 assert.match(M.codeProblem('ÄPFEL','',state),/ohne Umlaute/);
 assert.match(M.codeProblem('NEU','0',state),/Einlösungen je Code/);
 assert.equal(M.normalizeCode(' sommer 10 '),'SOMMER10');
});

test('texts: value, rules, status, uses',()=>{
 const [p,c]=M.toPromotionState({promotions:[PROMO,COUPON]}).promotions;
 assert.equal(M.valueText(p),'10 %');
 assert.equal(M.valueText({type:'percent_off',percent:12.5,amountCents:null}),'12,5 %');
 assert.equal(M.valueText(c),'5,00 €');
 assert.equal(M.valueText({type:'free_delivery',percent:null,amountCents:null}),'Gratis-Lieferung');
 assert.equal(M.rulesText(p,PRODUCTS,CATEGORIES),'ab 20,00 € · nur Kategorie Getränke · ohne Ayran · bis 01.01.2027, 00:00');
 assert.equal(M.rulesText(c,PRODUCTS,CATEGORIES),'nur Neukunden (Konto höchstens 30 Tage alt) · max. 1× je Kunde');
 assert.equal(M.rulesText({...p,targets:[],minOrderCents:0,endsAt:null,bundleRule:'only',isCombinable:true,orderTypes:['delivery'],usageLimitTotal:50},PRODUCTS,CATEGORIES),
  'nur Lieferung · Nur Menüs · kombinierbar · max. 50× insgesamt');
 const now=new Date('2026-10-24T10:00:00Z');
 assert.deepEqual(M.promotionStatus(p,now),{label:'Läuft',tone:'ok'});
 assert.equal(M.promotionStatus({...p,isActive:false},now).label,'Aus');
 assert.equal(M.promotionStatus({...p,endsAt:'2026-10-01T00:00:00Z'},now).label,'Abgelaufen');
 assert.equal(M.promotionStatus({...p,startsAt:'2026-11-01T00:00:00Z'},now).label,'Geplant');
 assert.equal(M.promotionStatus({...p,usageLimitTotal:3},now).label,'Aufgebraucht');
 assert.equal(M.promotionStatus({...c,codes:[{...c.codes[0],isActive:false}]},now).label,'Kein aktiver Code');
 assert.deepEqual(M.totals([p,c,{...p,isActive:false,uses:1,discountCents:100}],now),{running:2,uses:5,discountCents:1050});
 assert.equal(M.usesText(p),'3× eingelöst · 4,50 € Rabatt');
 assert.equal(M.codeUsesText(c.codes[0]),'1 von 100 eingelöst');
});

test('switching, deleting and codes call the audited RPCs with admin_ui',async()=>{
 const db=client({data:{canEdit:true,promotions:[COUPON]},error:null});
 await M.setPromotionActive(db,'t1','p2',false);
 await M.deletePromotion(db,'t1','p1');
 await M.saveCouponCode(db,'t1',{id:null,promotionId:'p2',code:' neu 5 ',maxUses:'1',isActive:true});
 await M.saveCouponCode(db,'t1',{id:'c1',promotionId:'p2',code:'WILLKOMMEN',maxUses:'',isActive:false});
 await M.deleteCouponCode(db,'t1','c1');
 assert.deepEqual(db.calls,[
  ['set_promotion_active_v1',{p_tenant_id:'t1',p_promotion_id:'p2',p_active:false,p_source:'admin_ui'}],
  ['delete_promotion_v1',{p_tenant_id:'t1',p_promotion_id:'p1',p_source:'admin_ui'}],
  ['save_coupon_code_v1',{p_tenant_id:'t1',p_source:'admin_ui',p_code:{id:null,promotionId:'p2',code:'NEU5',maxUses:1,isActive:true}}],
  ['save_coupon_code_v1',{p_tenant_id:'t1',p_source:'admin_ui',p_code:{id:'c1',promotionId:'p2',code:'WILLKOMMEN',maxUses:null,isActive:false}}],
  ['delete_coupon_code_v1',{p_tenant_id:'t1',p_code_id:'c1',p_source:'admin_ui'}]]);
});

test('refusals in German',async()=>{
 const said=async(error)=>{try{await M.deletePromotion(client({data:null,error}),'t1','p1');return null}catch(e){return e.message}};
 assert.match(await said({code:'42501',message:'x'}),/Inhaber und Admins/);
 assert.match(await said({code:'23503',message:'promotion in use'}),/ausschalten statt löschen/);
 assert.match(await said({code:'23503',message:'coupon code in use'}),/behält seinen Text/);
 assert.match(await said({code:'23505',message:'coupon code taken'}),/gibt es in diesem Betrieb schon/);
 assert.match(await said({code:'23514',message:'too many coupon codes'}),/1000 Codes/);
 assert.match(await said({code:'23514',message:'too many promotions'}),/200 Aktionen/);
 assert.match(await said({code:'22023',message:'promotion has codes'}),/bleibt ein Coupon/);
 assert.match(await said({code:'22023',message:'unknown product'}),/neu laden/);
 assert.match(await said({code:'P0002',message:'promotion not found'}),/gibt es nicht mehr/);
 assert.equal(await M.loadPromotions(client({data:null,error:{code:'42501'}}),'t1'),null);
});

test('usage list: page of list_promotion_redemptions_v1, texts and why a use does not count',async()=>{
 const row={id:'r1',createdAt:'2026-10-24T12:05:00Z',promotionId:'p2',label:'5 € Willkommen',code:'WILLKOMMEN',source:'coupon',type:'amount_off',discountCents:500,
  deliveryDiscountCents:0,orderId:'o1',orderNumber:123,orderType:'pickup',orderStatus:'cancelled',paymentStatus:'pending',orderTotalCents:1250,counts:false};
 const db=client({data:{redemptions:[row,{id:'kaputt'}],hasMore:true},error:null});
 const page=await M.loadRedemptions(db,'t1','p2',50);
 assert.deepEqual(db.calls,[['list_promotion_redemptions_v1',{p_tenant_id:'t1',p_promotion_id:'p2',p_limit:50,p_offset:50}]]);
 assert.equal(page.hasMore,true);
 assert.equal(page.redemptions.length,1);
 const r=page.redemptions[0];
 assert.equal(M.redemptionText(r),'Bestellung #123 · 24.10.2026, 14:05 · Gutschein WILLKOMMEN · 5 € Willkommen');
 assert.equal(M.redemptionAmount({...r,deliveryDiscountCents:250}),'−7,50 €');
 assert.equal(M.redemptionNote(r),'storniert, zählt nicht');
 assert.equal(M.redemptionNote({...r,orderStatus:'picked_up',paymentStatus:'refunded'}),'erstattet, zählt nicht');
 assert.equal(M.redemptionNote({...r,orderStatus:'new',paymentStatus:'failed'}),'Zahlung fehlgeschlagen, zählt nicht');
 assert.equal(M.redemptionNote({...r,counts:true}),null);
});

test('navigation and audit: owners and admins see Aktionen / Coupons; changes are described',()=>{
 for(const role of ['owner','admin'])assert.ok(R.viewsForRole(role).includes('promotions'),role);
 for(const role of ['staff','cashier','kitchen','driver'])assert.ok(!R.viewsForRole(role).includes('promotions'),role);
 const ev=(action,previous,next)=>R.describeAuditEvent({action,previous,next,actorEmail:'chef@example.invalid',actorRole:'owner',source:'admin_ui',createdAt:'',target:'x'});
 assert.match(ev('promotion.created',null,{name:'Herbst',trigger:'automatic'}),/^Aktion „Herbst“ angelegt/);
 assert.match(ev('promotion.updated',{name:'Herbst',isActive:true,trigger:'automatic'},{name:'Herbst',isActive:false,trigger:'automatic'}),/^Aktion „Herbst“ ausgeschaltet/);
 assert.match(ev('promotion.updated',{name:'A',isActive:true,trigger:'coupon'},{name:'B',isActive:true,trigger:'coupon'}),/^Coupon „B“ geändert/);
 assert.match(ev('promotion.deleted',{name:'Alt',trigger:'coupon'},null),/^Coupon „Alt“ gelöscht/);
 assert.match(ev('coupon_code.created',null,{code:'NEU'}),/^Gutscheincode NEU angelegt/);
 assert.match(ev('coupon_code.updated',{code:'NEU',isActive:true},{code:'NEU',isActive:false}),/^Gutscheincode NEU ausgeschaltet/);
 assert.match(ev('coupon_code.updated',{code:'ALT',isActive:true},{code:'NEU',isActive:true}),/^Gutscheincode ALT geändert in NEU/);
 assert.match(ev('coupon_code.deleted',{code:'NEU'},null),/^Gutscheincode NEU gelöscht/);
});

test('priority: read, checked 0 to 100, saved with the promotion, named in the rules',async()=>{
 const [p]=M.toPromotionState({promotions:[{...PROMO,priority:20}]}).promotions;
 assert.equal(p.priority,20);
 assert.equal(M.toPromotionState({promotions:[PROMO]}).promotions[0].priority,0,'older answers without a priority: 0');
 assert.equal(M.promotionForm(p).priority,'20');
 assert.equal(M.newPromotionForm('automatic').priority,'0');
 for(const bad of ['','101','-1','1,5','x'])assert.match(M.promotionProblem(valid({priority:bad}),{promotions:[]}),/Priorität/,bad);
 assert.equal(M.promotionProblem(valid({priority:'100'}),{promotions:[]}),null);
 assert.equal(M.promotionPayload(valid({priority:'5'})).priority,5);
 assert.match(M.rulesText(p,PRODUCTS,CATEGORIES),/Priorität 20/);
 assert.doesNotMatch(M.rulesText({...p,priority:0},PRODUCTS,CATEGORIES),/Priorität/);
 const db=client({data:{canEdit:true,promotions:[{...PROMO,priority:50}],savedId:'p1'},error:null});
 const saved=await M.savePromotion(db,'t1',{...M.promotionForm(p),priority:'50'});
 assert.deepEqual(db.calls.map(c=>[c[0],c[1].p_promotion.priority]),[['save_promotion_v1',50]],'one call');
 assert.deepEqual([saved.savedId,saved.promotions[0].priority],['p1',50]);
});

test('credit balances (get_customer_credit_v1): read-only list, malformed rows dropped',async()=>{
 const db=client({data:{totalCents:1500,accounts:[{customerId:'c1',name:'Kunde Eins',balanceCents:1000,entries:2,lastEntryAt:'2026-10-24T12:05:00Z'},
  {customerId:'c2',name:'',balanceCents:-200,entries:1,lastEntryAt:'2026-10-23T08:00:00Z'},{name:'ohne id'}]},error:null});
 const s=await M.loadCustomerCredit(db,'t1');
 assert.deepEqual(db.calls,[['get_customer_credit_v1',{p_tenant_id:'t1'}]]);
 assert.equal(s.totalCents,1500);
 assert.deepEqual(s.accounts.map(a=>[a.name,a.balanceCents]),[['Kunde Eins',1000],['Ohne Namen',-200]]);
 assert.equal(M.creditMeta(s.accounts[0]),'2 Buchungen · zuletzt 24.10.2026, 14:05');
 assert.equal(M.creditMeta({...s.accounts[1],lastEntryAt:''}),'1 Buchung');
 assert.equal(await M.loadCustomerCredit(client({data:null,error:{message:'not authorized'}}),'t1'),null);
});

const BXGY={...PROMO,id:'p5',name:'Pide + Cola',publicLabel:'Pide kaufen, Cola gratis',type:'buy_x_get_y',percent:null,minOrderCents:0,endsAt:null,
 buyQuantity:2,getQuantity:1,rewardPercent:50,repeatable:true,
 targets:[{productId:'pide',categoryId:null,exclude:false,role:'qualifier'},{productId:'ayran',categoryId:null,exclude:true,role:'qualifier'},{productId:'cola',categoryId:null,exclude:false,role:'reward'}]};
const FREE={...PROMO,id:'p6',name:'Getränk gratis',publicLabel:'ab 25 € Getränk nach Wahl',type:'free_product',percent:null,minOrderCents:2500,endsAt:null,
 buyQuantity:null,getQuantity:1,rewardPercent:100,repeatable:false,targets:[{productId:null,categoryId:'drinks',exclude:false,role:'reward'}]};
const CATALOG=[{id:'pide',name:'Pide'},{id:'cola',name:'Cola'},{id:'ayran',name:'Ayran'}];

test('Kaufe X – bekomme Y gratis: a new one is 1 + 1, 100 %, the trigger product and the free item (same, product or category) as roles',()=>{
 const form=valid({type:'buy_x_get_y',percent:''});
 assert.match(M.promotionProblem(form,{promotions:[]}),/was der Kunde kauft/);
 const picked={...form,targets:M.withBxgyPick(form,'qualifier','pide')};
 assert.equal(M.promotionProblem(picked,{promotions:[]}),null);
 const same=M.promotionPayload(picked);
 assert.deepEqual([same.type,same.percent,same.buyQuantity,same.getQuantity,same.rewardPercent,same.repeatable,same.targets],
  ['buy_x_get_y',null,1,1,100,false,[{productId:'pide',exclude:false,role:'qualifier'}]]);
 const cola={...picked,targets:M.withBxgyPick(picked,'reward','cola')};
 assert.deepEqual(M.promotionPayload(cola).targets,[{productId:'pide',exclude:false,role:'qualifier'},{productId:'cola',exclude:false,role:'reward'}]);
 const drinks={...cola,targets:M.withBxgyPick(cola,'reward','c:drinks')};
 assert.deepEqual(M.promotionPayload(drinks).targets.at(-1),{categoryId:'drinks',exclude:false,role:'reward'});
 assert.equal(M.bxgyPick(drinks,'reward'),'c:drinks');
 assert.deepEqual(M.promotionPayload({...drinks,targets:M.withBxgyPick(drinks,'reward','')}).targets,[{productId:'pide',exclude:false,role:'qualifier'}],'back to the same product');
 const percent=M.promotionPayload({...drinks,type:'percent_off',percent:'10'});
 assert.deepEqual([percent.buyQuantity,percent.getQuantity,percent.rewardPercent,percent.targets],[null,null,null,[{productId:'pide',exclude:false,role:'qualifier'}]],'no reward rows for other types');
 assert.equal(M.valueText({...same,percent:null,amountCents:null}),'Kaufe 1, bekomme 1 gratis');
});

test('reward types from the RPC: a saved buy_x_get_y keeps its values, exclusions and reward on save; a free product is listed, not edited',async()=>{
 const [bxgy,free]=M.toPromotionState({promotions:[BXGY,FREE]}).promotions;
 assert.deepEqual([bxgy.buyQuantity,bxgy.getQuantity,bxgy.rewardPercent,bxgy.repeatable],[2,1,50,true]);
 assert.equal(M.isEditable(bxgy),true);
 assert.equal(M.isEditable(free),false);
 assert.equal(M.valueText(bxgy),'Kaufe 2, bekomme 1 50 % günstiger (mehrfach)');
 assert.equal(M.valueText(free),'1 Gratisprodukt nach Wahl');
 assert.equal(M.rulesText(bxgy,CATALOG,CATEGORIES),'beim Kauf von Pide · ohne Ayran · gratis: Cola');
 assert.equal(M.rulesText(free,CATALOG,CATEGORIES),'ab 25,00 € · gratis: Kategorie Getränke');
 const db=client({data:{canEdit:true,promotions:[BXGY],savedId:'p5'},error:null});
 await M.savePromotion(db,'t1',M.promotionForm(bxgy));
 const sent=db.calls[0][1].p_promotion;
 assert.deepEqual([sent.buyQuantity,sent.getQuantity,sent.rewardPercent,sent.repeatable],[2,1,50,true]);
 assert.deepEqual(sent.targets,[{productId:'pide',exclude:false,role:'qualifier'},{productId:'ayran',exclude:true,role:'qualifier'},{productId:'cola',exclude:false,role:'reward'}]);
 assert.match(M.promotionProblem(M.promotionForm(free),{promotions:[]}),/nur ein- und ausschalten/);
});

test('nur mit Kundenkonto: read for coupons only, off for a new coupon, saved with the coupon, named in the rules',async()=>{
 const [p,c]=M.toPromotionState({promotions:[{...PROMO,requiresAccount:true},{...COUPON,requiresAccount:true}]}).promotions;
 assert.equal(p.requiresAccount,false,'an automatic promotion never requires an account');
 assert.equal(c.requiresAccount,true);
 assert.equal(M.toPromotionState({promotions:[COUPON]}).promotions[0].requiresAccount,false,'older answers without the field: off');
 assert.equal(M.newPromotionForm('coupon').requiresAccount,false,'off by default');
 assert.equal(M.promotionForm(c).requiresAccount,true);
 assert.equal(M.promotionPayload({...M.promotionForm(c),requiresAccount:true}).requiresAccount,true);
 assert.equal(M.promotionPayload({...M.promotionForm(c),requiresAccount:false}).requiresAccount,false);
 assert.equal(M.promotionPayload(valid({requiresAccount:true})).requiresAccount,false,'an automatic promotion saves it off');
 assert.equal(M.rulesText(c,PRODUCTS,CATEGORIES),'nur mit Kundenkonto · nur Neukunden (Konto höchstens 30 Tage alt) · max. 1× je Kunde');
 assert.doesNotMatch(M.rulesText({...c,requiresAccount:false},PRODUCTS,CATEGORIES),/Kundenkonto ·/);
 const db=client({data:{canEdit:true,promotions:[{...COUPON,requiresAccount:true}],savedId:'p2'},error:null});
 await M.savePromotion(db,'t1',{...M.promotionForm(c),requiresAccount:true});
 assert.deepEqual(db.calls.map(x=>[x[0],x[1].p_promotion.requiresAccount]),[['save_promotion_v1',true]],'one call with the switch');
});
