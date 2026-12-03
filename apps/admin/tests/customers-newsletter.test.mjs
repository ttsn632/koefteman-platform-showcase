// Kunden and Newsletter in the admin (apps/admin/src/customerModel.ts, docs/KUNDEN_NEWSLETTER.md): the pages talk to the
// audited RPCs with exactly the documented payload (p_source admin_ui), read customers, subscribers and the consent proof
// defensively, describe them in German; only owners and admins see the pages; changes appear in the audit trail.
// Mocked RPC client; no network. The RPCs themselves are tested in supabase/tests/customers_newsletter.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/customerModel.ts');
const R=await loadModule('../src/roleModel.ts');
const S=await loadModule('../src/sidebarModel.ts');

const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return typeof answer==='function'?answer(name):answer}}};
const ANNA={kind:'account',customerId:'c1',name:'Anna',email:'anna@example.de',phone:'0151 1',orders:2,revenueCents:3000,
 firstOrderAt:'2026-10-18T10:00:00Z',lastOrderAt:'2026-10-26T10:00:00Z',registeredAt:'2026-10-01T10:00:00Z',newsletter:'confirmed'};
const GUEST={kind:'guest',customerId:null,name:'Gast',email:'gast@example.de',phone:null,orders:1,revenueCents:1500,
 firstOrderAt:'2026-10-20T10:00:00Z',lastOrderAt:'2026-10-20T10:00:00Z',registeredAt:null,newsletter:null};

test('customers: list from the RPC, malformed rows dropped, defaults without data',()=>{
 const l=M.toCustomerList({currency:'EUR',counts:{customers:3,accounts:2,guests:1,subscribed:1},customers:[ANNA,GUEST,{kind:'vip'},null,{...GUEST,newsletter:'spam',orders:-1}],hasMore:true});
 assert.deepEqual(l.counts,{customers:3,accounts:2,guests:1,subscribed:1,students:0,raffle:0});assert.equal(l.hasMore,true);
 assert.equal(l.customers.length,3);assert.equal(l.customers[2].newsletter,null);assert.equal(l.customers[2].orders,0);
 assert.deepEqual(M.toCustomerList(null),{currency:'EUR',counts:{customers:0,accounts:0,guests:0,subscribed:0,students:0,raffle:0},customers:[],hasMore:false});
});

// Student mark, raffle lot and age check (migration 202611131601, docs/SCHUELERANGEBOT.md, docs/KUNDENKONTO_ALTER.md).
test('students: mark, lot and age check read defensively; the filter and the switch use the documented payloads',async()=>{
 const STUDENT={...ANNA,customerId:'c9',student:{source:'self',since:'2026-11-13T10:00:00Z',validUntil:'2027-07-31'},
  raffle:{participantNumber:7,status:'awaiting_guardian'},ageCheck:'awaiting_guardian'};
 const l=M.toCustomerList({counts:{customers:2,accounts:2,guests:0,subscribed:0,students:1},customers:[STUDENT,
  {...ANNA,student:{source:'robot',validUntil:'2027-07-31'},raffle:{participantNumber:'x',status:'active'},ageCheck:'maybe'}]});
 assert.equal(l.counts.students,1);
 assert.deepEqual([l.customers[0].student,l.customers[0].raffle,l.customers[0].ageCheck],
  [{source:'self',since:'2026-11-13T10:00:00Z',validUntil:'2027-07-31'},{participantNumber:7,status:'awaiting_guardian'},'awaiting_guardian']);
 assert.deepEqual([l.customers[1].student,l.customers[1].raffle,l.customers[1].ageCheck],[null,null,null]);
 assert.equal(M.studentMeta(STUDENT.student),'Selbst eingetragen am 13.11.2026, gültig bis 31.07.2027');
 assert.equal(M.studentMeta({source:'admin',since:'',validUntil:'2027-07-31'}),'Im Admin gesetzt, gültig bis 31.07.2027');
 assert.equal(M.RAFFLE_LABELS.awaiting_guardian,'Los wartet auf Eltern vor Ort');assert.equal(M.AGE_CHECK_LABELS.undeclared,'Alter fehlt');
 const db=client({data:{customerId:'c9',student:null},error:null});
 await M.loadCustomers(db,'t1',{...M.DEFAULT_QUERY,student:'student'});
 assert.equal(await M.setCustomerStudent(db,'t1','c9',false),null);
 assert.deepEqual(db.calls,[
  ['list_customers_v1',{p_tenant_id:'t1',p_search:null,p_kind:'all',p_newsletter:'all',p_sort:'last_order',p_limit:50,p_offset:0,p_source:'admin_ui',p_student:'student'}],
  ['set_customer_student_v1',{p_tenant_id:'t1',p_customer_id:'c9',p_student:false,p_source:'admin_ui'}]]);
 await assert.rejects(M.setCustomerStudent(client({data:null,error:{code:'PGRST202'}}),'t1','c9',true),/Datenbank-Update fehlt/);
});

test('customers: texts in German',()=>{
 assert.equal(M.customerTitle(ANNA),'Anna');assert.equal(M.customerTitle({...GUEST,name:''}),'gast@example.de');
 assert.equal(M.customerContact(ANNA),'anna@example.de · 0151 1');assert.equal(M.customerContact({...GUEST,email:null}),'—');
 assert.equal(M.customerMeta(ANNA,'EUR'),'Kundenkonto seit 01.10.2026 · 2 Bestellungen · 30,00 € · erste 18.10.2026, letzte 26.10.2026');
 assert.equal(M.customerMeta(GUEST,'EUR'),'Gast · 1 Bestellung · 15,00 € · am 20.10.2026');
 assert.equal(M.customerInitials({name:'Anna Becker',email:null}),'AB');assert.equal(M.customerInitials(ANNA),'AN');
 assert.equal(M.customerInitials({name:'',email:'gast@example.de'}),'GA');assert.equal(M.customerInitials({name:'',email:null}),'·');
 assert.equal(M.customerDay('2026-10-20T10:00:00Z'),'20.10.2026');assert.equal(M.customerDay(null),'—');
 assert.equal(M.customerMeta({...ANNA,orders:0,revenueCents:0,firstOrderAt:null,lastOrderAt:null},'EUR'),'Kundenkonto seit 01.10.2026 · 0 Bestellungen');
});

test('calls: the documented payloads with p_source admin_ui; errors in German',async()=>{
 const db=client({data:{},error:null});
 await M.loadCustomers(db,'t1',{search:'  anna ',kind:'guest',newsletter:'none',sort:'revenue'},50);
 await M.loadCustomers(db,'t1');
 await M.loadSubscribers(db,'t1','pending',' @example ',50);
 await M.loadSubscribers(db,'t1');
 await M.loadConsentEvents(db,'t1','s1');
 await M.setNewsletterEnabled(db,'t1',true);
 await M.unsubscribeSubscriber(db,'t1','s1');
 assert.deepEqual(db.calls,[
  ['list_customers_v1',{p_tenant_id:'t1',p_search:'anna',p_kind:'guest',p_newsletter:'none',p_sort:'revenue',p_limit:50,p_offset:50,p_source:'admin_ui'}],
  ['list_customers_v1',{p_tenant_id:'t1',p_search:null,p_kind:'all',p_newsletter:'all',p_sort:'last_order',p_limit:50,p_offset:0,p_source:'admin_ui'}],
  ['list_newsletter_subscribers_v1',{p_tenant_id:'t1',p_status:'pending',p_search:'@example',p_limit:50,p_offset:50,p_source:'admin_ui'}],
  ['list_newsletter_subscribers_v1',{p_tenant_id:'t1',p_status:null,p_search:null,p_limit:50,p_offset:0,p_source:'admin_ui'}],
  ['get_newsletter_subscriber_v1',{p_tenant_id:'t1',p_subscriber_id:'s1',p_source:'admin_ui'}],
  ['set_newsletter_settings_v1',{p_tenant_id:'t1',p_enabled:true,p_source:'admin_ui'}],
  ['unsubscribe_newsletter_subscriber_v1',{p_tenant_id:'t1',p_subscriber_id:'s1',p_source:'admin_ui'}]]);
 await assert.rejects(M.loadCustomers(client({data:null,error:{code:'42501'}}),'t1'),/Nur Inhaber und Admins/);
 await assert.rejects(M.unsubscribeSubscriber(client({data:null,error:{code:'22023',message:'already unsubscribed'}}),'t1','s1'),/bereits abgemeldet/);
 await assert.rejects(M.loadConsentEvents(client({data:null,error:{code:'P0002'}}),'t1','s1'),/nicht mehr/);
});

test('subscribers and proof: read defensively, described in German, no network value',()=>{
 const l=M.toSubscriberList({canEdit:true,settings:{enabled:true},counts:{pending:1,confirmed:2,unsubscribed:0},hasMore:false,subscribers:[
  {id:'s1',email:'a@example.de',status:'confirmed',requestedAt:'2026-10-27T10:00:00Z',confirmedAt:'2026-10-27T10:05:00Z',unsubscribedAt:null,expired:false,source:'checkout'},
  {id:'s2',email:'b@example.de',status:'pending',requestedAt:'2026-10-20T10:00:00Z',confirmedAt:null,unsubscribedAt:null,expired:true,source:'shop_form'},
  {id:'s3',email:'c@example.de',status:'deleted'},{email:'x'}]});
 assert.equal(l.canEdit,true);assert.equal(l.enabled,true);assert.deepEqual(l.counts,{pending:1,confirmed:2,unsubscribed:0});
 assert.equal(l.subscribers.length,2);
 assert.match(M.subscriberMeta(l.subscribers[0]),/^Bestätigt 27\.10\.2026, \d\d:05 · über Kasse im Shop$/);
 assert.match(M.subscriberMeta(l.subscribers[1]),/^Link abgelaufen \(angefragt 20\.10\.2026, \d\d:00\) · über Newsletter-Seite im Shop$/);
 assert.deepEqual(M.toSubscriberList(null),{canEdit:false,enabled:false,counts:{pending:0,confirmed:0,unsubscribed:0},subscribers:[],hasMore:false});
 const events=M.toConsentEvents({events:[
  {event:'requested',source:'checkout',createdAt:'2026-10-27T10:00:00Z',consentVersion:'nl-2026-10-28',consentText:'Ja, ich möchte …',networkRecorded:true,networkHash:'\\xab'},
  {event:'confirmed',source:'confirm_link',createdAt:'2026-10-27T10:05:00Z',consentVersion:'nl-2026-10-28',consentText:'Ja, ich möchte …',networkRecorded:true},
  {event:'unsubscribed',source:'ai',createdAt:'2026-10-28T10:00:00Z',consentVersion:null,consentText:null,networkRecorded:false},{event:'deleted'}]});
 assert.equal(events.length,3);assert.ok(!('networkHash' in events[0]),'hash kept');
 assert.match(M.consentEventText(events[0]),/^27\.10\.2026, \d\d:00 · Anmeldung über Kasse im Shop \(Text nl-2026-10-28, Anschluss gespeichert\)$/);
 assert.match(M.consentEventText(events[1]),/· Bestätigt über Bestätigungslink \(Anschluss gespeichert\)$/);
 assert.match(M.consentEventText(events[2]),/· Abgemeldet über KI$/);
 // The tab Newsletter of the customer account (source account).
 const account=M.toSubscriberList({subscribers:[{id:'s4',email:'d@example.de',status:'confirmed',requestedAt:'2026-11-03T10:00:00Z',confirmedAt:'2026-11-03T10:05:00Z',unsubscribedAt:null,expired:false,source:'account'}]});
 assert.match(M.subscriberMeta(account.subscribers[0]),/ · über Kundenkonto im Shop$/);
 const [fromAccount]=M.toConsentEvents({events:[{event:'unsubscribed',source:'account',createdAt:'2026-11-03T11:00:00Z',consentVersion:null,consentText:null,networkRecorded:false}]});
 assert.match(M.consentEventText(fromAccount),/· Abgemeldet über Kundenkonto im Shop$/);
});

test('navigation and audit: Wachstum -> Kunden and Newsletter for owners and admins only; newsletter changes in the audit trail',()=>{
 for(const role of ['owner','admin'])for(const view of ['customers','newsletter'])assert.ok(R.viewsForRole(role).includes(view),`${role} ${view}`);
 for(const role of ['staff','kitchen','driver'])for(const view of ['customers','newsletter'])assert.ok(!R.viewsForRole(role).includes(view),`${role} ${view}`);
 assert.deepEqual(R.viewsForRole(null),['overview']);
 const growth=S.NAV_GROUPS.find(g=>g.label==='Wachstum').views;
 assert.deepEqual(growth.slice(growth.indexOf('customers'),growth.indexOf('customers')+2),['customers','newsletter']);
 const ev=(action,previous,next,source='ai')=>R.describeAuditEvent({action,previous,next,actor_role:'admin',source,target:'x',created_at:'2026-10-28T10:00:00Z'});
 assert.equal(ev('newsletter_settings.updated',{isEnabled:false},{isEnabled:true}),'Newsletter-Anmeldung im Shop eingeschaltet (Admin via KI)');
 assert.equal(ev('newsletter_settings.updated',{isEnabled:true},{isEnabled:false},'admin_ui'),'Newsletter-Anmeldung im Shop ausgeschaltet (Admin via Admin)');
 assert.equal(ev('newsletter.unsubscribed',{status:'confirmed'},{status:'unsubscribed'},'api'),'Newsletter-Adresse abgemeldet (Admin via API)');
});

test('customers footer: the page against all customers, but only the matches (with + for more) when searching or filtering',()=>{
 const list=(n,hasMore)=>({counts:{customers:250,accounts:0,guests:250,subscribed:0},customers:Array.from({length:n},()=>({})),hasMore});
 assert.equal(M.customerCountLabel(list(50,true),false),'1–50 von 250');
 assert.equal(M.customerCountLabel(list(3,false),true),'3 Treffer');
 assert.equal(M.customerCountLabel(list(50,true),true),'50+ Treffer');
});
