// Empfehlungen in the admin (apps/admin/src/referralModel.ts, docs/EMPFEHLUNGEN.md): the page talks to the audited
// referral RPCs with exactly the documented payload and source, validates the settings like the database, shows the
// key figures, statuses and hold reasons in German, offers Storno and Betrug only where the server allows them, and the
// audit trail describes every referral change. Mocked RPC client; no network. The RPCs themselves are tested in
// supabase/tests/referrals and supabase/tests/referral_admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/referralModel.ts');
const R=await loadModule('../src/roleModel.ts');
const S=await loadModule('../src/sidebarModel.ts');

const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return typeof answer==='function'?answer(name,args):answer}}};
const PROGRAM={canEdit:true,settings:{isEnabled:true,minOrderCents:1500,referrerPromotionId:'p-reward',inviteePromotionId:null,maxRewardsPerPeriod:5,rewardPeriodDays:30,requiresApproval:false,memberPromotionId:null},
 stats:{codes:4,referrals:5,pending:1,held:1,rewarded:1,limitReached:0,rejected:2,qualified:4,cancelled:1,fraud:1,rewardsActive:1,rewardsRedeemed:1,rewardsHeld:2,rewardsRevoked:1}};
const ROW={id:'r1',claimedAt:'2026-10-24T10:00:00Z',status:'held',holdReasons:['same_connection'],qualifiedAt:'2026-10-24T12:00:00Z',decision:null,decidedAt:null,
 referrer:{customerId:'c1',name:'Anna',code:'AH69VHQY'},invitee:{customerId:'c2',name:'Berta'},
 qualifyingOrder:{id:'o1',orderNumber:'1042',status:'picked_up',paymentStatus:'paid',subtotalCents:1750},
 rewards:[{id:'g1',recipient:'referrer',status:'held',holdReasons:['same_connection','manual_review'],code:null,label:'Gratis Köfte',redeemed:false,createdAt:'2026-10-24T12:00:00Z',decidedAt:null,revokedAt:null}]};
const PROMOTIONS={canEdit:true,promotions:[{id:'p-reward',trigger:'coupon',name:'Gratis Köfte',publicLabel:'Köfte gratis',isActive:true},
 {id:'p-auto',trigger:'automatic',name:'Herbst',publicLabel:'10 %',isActive:true},{id:'p-welcome',trigger:'coupon',name:'Willkommen',publicLabel:'3 €',isActive:false}]};

test('program and rows from the RPCs; malformed rows are dropped; only coupons are rewards',()=>{
 const p=M.toProgram(PROGRAM);
 assert.deepEqual(p.settings,PROGRAM.settings);
 assert.equal(p.stats.qualified,4);
 assert.deepEqual(M.toProgram(null).settings,{isEnabled:false,minOrderCents:0,referrerPromotionId:null,inviteePromotionId:null,maxRewardsPerPeriod:null,rewardPeriodDays:30,requiresApproval:false,memberPromotionId:null});
 assert.equal(M.toProgram({...PROGRAM,settings:{...PROGRAM.settings,memberPromotionId:'p-welcome'}}).settings.memberPromotionId,'p-welcome');
 const r=M.toReferral(ROW);
 assert.deepEqual(r.referrer,{customerId:'c1',name:'Anna',code:'AH69VHQY'});
 assert.equal(r.rewards[0].status,'held');
 assert.equal(M.toReferral({...ROW,status:'weird'}),null);
 assert.equal(M.toReferral({...ROW,referrer:{name:'x'}}),null);
 assert.deepEqual(M.rewardOptions(PROMOTIONS).map(o=>o.id),['p-reward','p-welcome']);
});

test('settings: validated like save_referral_settings_v1 and sent with every key',async()=>{
 const rewards=M.rewardOptions(PROMOTIONS);
 const form=M.settingsForm(M.toProgram(PROGRAM).settings);
 assert.equal(form.minOrder,'15,00');
 assert.equal(M.settingsProblem(form,rewards),null);
 assert.match(M.settingsProblem({...form,referrerPromotionId:''},rewards),/Belohnung für den Werbenden/);
 assert.equal(M.settingsProblem({...form,isEnabled:false,referrerPromotionId:''},rewards),null,'off needs no reward');
 assert.match(M.settingsProblem({...form,minOrder:'abc'},rewards),/Mindestbestellwert/);
 assert.match(M.settingsProblem({...form,maxRewards:'0'},rewards),/1 bis 1000/);
 assert.equal(M.settingsProblem({...form,brake:false,maxRewards:'0'},rewards),null,'no brake, no count');
 assert.match(M.settingsProblem({...form,periodDays:'400'},rewards),/1 bis 365/);
 assert.match(M.settingsProblem({...form,inviteePromotionId:'gone'},rewards),/neu laden/);
 assert.deepEqual(M.settingsPayload({...form,inviteePromotionId:'p-welcome',brake:false,minOrder:''}),
  {isEnabled:true,minOrderCents:0,referrerPromotionId:'p-reward',inviteePromotionId:'p-welcome',maxRewardsPerPeriod:null,rewardPeriodDays:30,requiresApproval:false,memberPromotionId:null});
 // No minimum for the friend's first order (owner, 18.11.2026): empty, 0 and 0,00 all save 0; 0 shows as empty.
 for(const minOrder of ['','0','0,00'])assert.equal(M.settingsProblem({...form,minOrder},rewards),null,minOrder),assert.equal(M.settingsPayload({...form,minOrder}).minOrderCents,0,minOrder);
 assert.equal(M.settingsForm({...M.toProgram(PROGRAM).settings,minOrderCents:0}).minOrder,'');
 // The offer for every customer account: a coupon of this business, sent as memberPromotionId (empty: none).
 assert.equal(M.settingsPayload({...form,memberPromotionId:'p-welcome'}).memberPromotionId,'p-welcome');
 assert.match(M.settingsProblem({...form,memberPromotionId:'gone'},rewards),/neu laden/);
 assert.equal(M.settingsForm({...M.toProgram(PROGRAM).settings,memberPromotionId:'p-welcome'}).memberPromotionId,'p-welcome');
 const db=client({data:PROGRAM,error:null});
 await M.saveSettings(db,'t1',form);
 assert.deepEqual(db.calls,[['save_referral_settings_v1',{p_tenant_id:'t1',p_settings:M.settingsPayload(form),p_source:'admin_ui'}]]);
});

test('key figures: invited, qualified, rewarded, zur Prüfung, revoked',()=>{
 const t=M.tiles(M.toProgram(PROGRAM).stats);
 assert.deepEqual(t.map(x=>[x.label,x.value]),[['Eingeladen',5],['Qualifiziert',4],['Belohnt',1],['Zur Prüfung',2],['Widerrufen',1]]);
 assert.equal(t[3].tone,'danger','waiting rewards stand out');
 assert.match(t[4].hint,/1 als Betrug, 1 storniert/);
 const member=M.tiles(M.toProgram({...PROGRAM,stats:{...PROGRAM.stats,memberOffers:3,memberOffersRedeemed:2}}).stats);
 assert.deepEqual(member.at(-1),{label:'Konto-Angebot',value:3,hint:'2 eingelöst'},'the account offer counts once taken');
});

test('texts: statuses, hold reasons, rewards and the question before Storno or Betrug',()=>{
 assert.deepEqual(M.referralStatus({status:'held',decision:null}),{label:'Zur Prüfung',tone:'warn'});
 assert.equal(M.referralStatus({status:'rejected',decision:'fraud'}).label,'Betrug');
 assert.equal(M.referralStatus({status:'rejected',decision:'cancelled'}).label,'Storniert');
 assert.equal(M.holdText(['same_connection','manual_review','new_reason']),'gleiche Internetverbindung wie der Werbende · jede Belohnung wird geprüft (Einstellung) · new_reason');
 assert.equal(M.holdText(['invitee_phone_unverified','referrer_phone_unverified']),'geworbenes Konto hat keine bestätigte Handynummer · Werbender hat keine bestätigte Handynummer');
 const r=M.toReferral(ROW);
 assert.equal(M.rewardText(r.rewards[0]),'Werbender: Gratis Köfte – zur Prüfung');
 assert.equal(M.rewardText({...r.rewards[0],status:'active',code:'REF-ABCDEFGHJK',redeemed:true}),'Werbender: Gratis Köfte – eingelöst (REF-ABCDEFGHJK)');
 assert.equal(M.orderText(r.qualifyingOrder),'Bestellung Nr. 1042 · 17,50 € Warenwert');
 assert.match(M.cancelQuestion(r,true),/^Als Betrug markieren: Anna → Berta\? Offene Belohnungen .*nicht zurücknehmen\.$/);
 assert.match(M.cancelQuestion({...r,rewards:[{...r.rewards[0],status:'active',redeemed:true}]},false),/schon eingelöste Belohnung bleibt/);
 assert.deepEqual(M.heldRewards(r).map(g=>g.id),['g1']);
});

test('Storno and Betrug only where the server allows them: fraud is final, a rejected referral can still be marked',()=>{
 assert.ok(M.canCancel({status:'held',decision:null})&&M.canMarkFraud({decision:null}));
 assert.ok(!M.canCancel({status:'rejected',decision:null})&&M.canMarkFraud({decision:null}));
 assert.ok(!M.canCancel({status:'rejected',decision:'cancelled'})&&M.canMarkFraud({decision:'cancelled'}));
 assert.ok(!M.canCancel({status:'rejected',decision:'fraud'})&&!M.canMarkFraud({decision:'fraud'}));
});

test('calls: list with filter and paging, review, Storno, Betrug, code switch, all with source admin_ui',async()=>{
 const db=client((name)=>({data:name==='list_referrals_v1'?{referrals:[ROW,{id:'broken'}],hasMore:true}:name==='list_referral_refusals_v1'?{refusals:[{id:'f1',createdAt:'x',reason:'self_referral',referrer:{name:'Anna',code:'AH69VHQY'},invitee:{name:'Carl'}}],hasMore:false}:{},error:null}));
 const page=await M.loadReferrals(db,'t1','review',50);
 assert.deepEqual(page.referrals.map(r=>r.id),['r1']);
 assert.equal(page.hasMore,true);
 assert.equal((await M.loadRefusals(db,'t1',0)).refusals[0].reason,'self_referral');
 await M.reviewReward(db,'t1','g1',true);
 await M.cancelReferral(db,'t1','r1',false);
 await M.cancelReferral(db,'t1','r1',true);
 assert.deepEqual(db.calls,[
  ['list_referrals_v1',{p_tenant_id:'t1',p_status:'review',p_limit:50,p_offset:50}],
  ['list_referral_refusals_v1',{p_tenant_id:'t1',p_limit:50,p_offset:0}],
  ['review_referral_reward_v1',{p_tenant_id:'t1',p_grant_id:'g1',p_approve:true,p_source:'admin_ui'}],
  ['cancel_referral_v1',{p_tenant_id:'t1',p_referral_id:'r1',p_fraud:false,p_source:'admin_ui'}],
  ['cancel_referral_v1',{p_tenant_id:'t1',p_referral_id:'r1',p_fraud:true,p_source:'admin_ui'}]]);
 assert.deepEqual(M.FILTERS.map(f=>f.value),['','review','pending','rewarded','limit_reached','rejected']);
});

test('refusals in German',async()=>{
 assert.match(M.referralError({code:'42501'}),/Inhaber und Admins/);
 assert.match(M.referralError({code:'22023',message:'referral closed'}),/schon abgeschlossen/);
 assert.match(M.referralError({code:'22023',message:'reward not held'}),/schon entschieden/);
 assert.match(M.referralError({code:'22023',message:'not a coupon promotion'}),/nur Coupons/);
 assert.match(M.referralError({code:'P0002'}),/neu laden/);
 await assert.rejects(M.cancelReferral(client({data:null,error:{code:'22023',message:'referral closed'}}),'t1','r1',true),/schon abgeschlossen/);
 assert.equal(await M.loadProgram(client({data:null,error:{code:'42501'}}),'t1'),null);
});

test('navigation and audit: Wachstum -> Empfehlungen for owners and admins; referral changes in the audit trail',()=>{
 for(const role of ['owner','admin'])assert.ok(R.viewsForRole(role).includes('referrals'),role);
 for(const role of ['staff','cashier','kitchen','driver'])assert.ok(!R.viewsForRole(role).includes('referrals'),role);
 assert.deepEqual(S.navGroups(R.viewsForRole('owner')).find(g=>g.label==='Wachstum').views,['promotions','statistics','customers','newsletter','loyalty','referrals','upselling','banners','adAssets','flyers','fraud']);
 const ev=(action,previous,next)=>R.describeAuditEvent({action,previous,next,actor_role:'owner',source:'admin_ui',target:'x',created_at:'2026-10-24T10:00:00Z'});
 assert.match(ev('referral_settings.updated',{isEnabled:false},{isEnabled:true}),/^Freunde werben eingeschaltet/);
 assert.match(ev('referral_settings.updated',{isEnabled:true,minOrderCents:0},{isEnabled:true,minOrderCents:1500}),/^Einstellungen von Freunde werben geändert/);
 assert.match(ev('referral_reward.approved',{status:'held'},{status:'active'}),/^Empfehlungs-Belohnung freigegeben/);
 assert.match(ev('referral_reward.rejected',{status:'held'},{status:'rejected'}),/^Empfehlungs-Belohnung abgelehnt/);
 assert.match(ev('referral.cancelled',{status:'rewarded'},{status:'rejected',decision:'cancelled'}),/^Empfehlung storniert/);
 assert.match(ev('referral.marked_fraud',{status:'held'},{status:'rejected',decision:'fraud'}),/^Empfehlung als Betrug markiert/);
});
