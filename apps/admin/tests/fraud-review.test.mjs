// Prüfliste in the admin (apps/admin/src/fraudModel.ts, docs/BETRUGSSIGNALE.md): the page talks to the audited RPCs
// with exactly the documented payload (the connection check is the only setting), names reasons and matches in German and
// never shows a value; the audit trail describes decisions and settings; only owners and admins see the page. Mocked
// RPC client; no network. The RPCs themselves are tested in supabase/tests/marketing_fraud.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/fraudModel.ts');
const R=await loadModule('../src/roleModel.ts');
const S=await loadModule('../src/sidebarModel.ts');

const REVIEW={id:'r1',reason:'account_match',signals:['email_match','connection_match'],details:{},status:'open',note:null,
 createdAt:'2026-10-24T12:00:00Z',decidedAt:null,expiresAt:'2027-01-22T12:00:00Z',accountDeleted:false,
 customer:{id:'c2',name:'Kunde Zwei',email:'zwei+neu@example.de',createdAt:'2026-10-24T12:00:00Z'},order:null,
 matches:[{customerId:'c1',customerName:'Kunde Eins',customerEmail:'zwei@example.de',orderId:null,orderNumber:null,orderName:null,deletedAccount:false,kinds:['email','connection'],lastAt:'2026-10-20T10:00:00Z'},
  {customerId:null,customerName:null,customerEmail:null,orderId:'o9',orderNumber:12,orderName:'Max',deletedAccount:false,kinds:['address'],lastAt:'2026-10-19T10:00:00Z'},
  {customerId:null,customerName:null,customerEmail:null,orderId:null,orderNumber:null,orderName:null,deletedAccount:true,kinds:['phone','bogus'],lastAt:'2026-10-18T10:00:00Z'}]};
const RAW={canEdit:true,settings:{connectionCheck:false},
 counts:{open:1,approved:0,rejected:2},reviews:[REVIEW,{id:'x',reason:'unknown',status:'open'},{reason:'account_match',status:'open'}],hasMore:false};
const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return answer}}};

test('state: counts, settings and reviews from the RPC; malformed rows and kinds are dropped; nothing means defaults',()=>{
 const s=M.toFraudState(RAW);
 assert.equal(s.canEdit,true);assert.deepEqual(s.counts,{open:1,approved:0,rejected:2});assert.deepEqual(s.settings,{connectionCheck:false});
 assert.equal(s.reviews.length,1);assert.equal(s.reviews[0].customer.name,'Kunde Zwei');
 assert.deepEqual(s.reviews[0].matches[2].kinds,['phone']);
 assert.deepEqual(M.toFraudState(null),{canEdit:false,settings:{connectionCheck:true},counts:{open:0,approved:0,rejected:0},reviews:[],hasMore:false});
 assert.deepEqual(M.toFraudState({settings:{connectionCheck:'nein',retentionDays:30}}).settings,{connectionCheck:true});
});

test('texts: who, why and whom it matches, in German, without any value',()=>{
 const r=M.toFraudState(RAW).reviews[0];
 assert.equal(M.reviewTitle(r),'Kunde Zwei · zwei+neu@example.de');
 assert.equal(M.reviewReasonText(r),'Neues Konto passt zu einem anderen: gleiche E-Mail-Adresse (auch mit Punkten oder +Zusatz), gleicher Internetanschluss kurz zuvor');
 assert.equal(M.reviewReasonText({reason:'registration_cluster',registrations:4,windowHours:24,signals:[]}),'4 neue Konten in 24 Std. vom selben Anschluss');
 assert.equal(M.reviewReasonText({reason:'reward_hold',registrations:null,windowHours:null,signals:['connection_match']}),'Neukundenvorteil angehalten: gleicher Internetanschluss kurz zuvor');
 assert.equal(M.toFraudState({reviews:[{...REVIEW,reason:'reward_hold'}]}).reviews.length,1);
 assert.equal(M.matchText(r.matches[0]),'Kunde Eins (zwei@example.de) · E-Mail, Anschluss');
 assert.equal(M.matchText(r.matches[1]),'Bestellung #12 (Gast Max) · Adresse');
 assert.equal(M.matchText(r.matches[2]),'Gelöschtes Konto · Telefon');
 assert.equal(M.reviewTitle({...r,customer:null,accountDeleted:true}),'Konto gelöscht');
 assert.match(M.reviewMeta(r),/^Eingetragen 24\.10\.2026, \d\d:\d\d · gelöscht am 22\.01\.2027, \d\d:\d\d$/);
 assert.match(M.reviewMeta({...r,status:'approved',decidedAt:'2026-10-25T09:00:00Z',expiresAt:null}),/Freigegeben 25\.10\.2026.*gilt, solange das Konto besteht$/);
});

test('calls: list with filter and page, decide with trimmed note, only the connection check as setting',async()=>{
 const db=client({data:RAW,error:null});
 await M.loadFraud(db,'t1','rejected',50);
 await M.decideReview(db,'t1','r1','approved','  bekannt ');
 await M.decideReview(db,'t1','r1','open','  ');
 await M.saveFraudSettings(db,'t1',{connectionCheck:false,retentionDays:30});
 assert.deepEqual(db.calls,[
  ['get_marketing_fraud_v1',{p_tenant_id:'t1',p_status:'rejected',p_limit:50,p_offset:50}],
  ['decide_marketing_fraud_review_v1',{p_tenant_id:'t1',p_review_id:'r1',p_status:'approved',p_note:'bekannt',p_source:'admin_ui'}],
  ['decide_marketing_fraud_review_v1',{p_tenant_id:'t1',p_review_id:'r1',p_status:'open',p_note:null,p_source:'admin_ui'}],
  ['set_marketing_fraud_settings_v1',{p_tenant_id:'t1',p_settings:{connectionCheck:false},p_source:'admin_ui'}]]);
 assert.equal(await M.loadFraud(client({data:null,error:{code:'42501'}}),'t1'),null);
});

test('refusals in German',async()=>{
 await assert.rejects(M.decideReview(client({data:null,error:{code:'42501'}}),'t1','r1','approved',null),/Nur Inhaber und Admins/);
 await assert.rejects(M.decideReview(client({data:null,error:{code:'P0002'}}),'t1','r1','approved',null),/gibt es nicht mehr/);
 await assert.rejects(M.decideReview(client({data:null,error:{code:'23505'}}),'t1','r1','open',null),/schon ein Eintrag offen/);
 await assert.rejects(M.saveFraudSettings(client({data:null,error:{code:'22023',message:'invalid settings'}}),'t1',M.DEFAULT_SETTINGS),/Einstellung ist ungültig/);
});

test('only owners and admins see the Prüfliste, under Wachstum; the audit trail names decisions and settings',()=>{
 for(const role of ['owner','admin'])assert.ok(R.viewsForRole(role).includes('fraud'),role);
 for(const role of ['staff','cashier','kitchen','driver'])assert.ok(!R.viewsForRole(role).includes('fraud'),role);
 assert.equal(S.NAV_GROUPS.find(g=>g.label==='Wachstum').views.at(-1),'fraud');
 const base={id:'a',created_at:'2026-10-24T12:00:00Z',actor_role:'owner',source:'admin_ui',target:'r1'};
 assert.equal(R.describeAuditEvent({...base,action:'fraud_review.decided',previous:{status:'open'},next:{status:'approved',note:'bekannt'}}),
  'Prüfliste: Konto freigegeben („bekannt“) (Inhaber via Admin)');
 assert.equal(R.describeAuditEvent({...base,action:'fraud_review.decided',previous:{status:'open'},next:{status:'rejected',note:null}}),
  'Prüfliste: Konto gesperrt (Inhaber via Admin)');
 assert.equal(R.describeAuditEvent({...base,source:'ai',action:'fraud_settings.updated',previous:{connectionCheck:true},next:{connectionCheck:false}}),
  'Prüfliste: Anschluss-Prüfung ausgeschaltet (Inhaber via KI)');
 assert.equal(R.describeAuditEvent({...base,action:'fraud_settings.updated',previous:{connectionCheck:false},next:{connectionCheck:true}}),
  'Prüfliste: Anschluss-Prüfung eingeschaltet (Inhaber via Admin)');
});
