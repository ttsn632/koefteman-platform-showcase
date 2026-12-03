// Raffle in the admin (apps/admin/src/raffleModel.ts, StudentRaffle.tsx, docs/GEWINNSPIEL.md): the draw overview with
// the advertising source, the Köfte im Brot products that give the extra lots, the student offer products, the parent's in-person consent, the entry at the food truck and
// the exclusion go through the audited RPCs with exactly the documented payload (p_source admin_ui), the answers are
// read defensively, the file for the draw holds only participant numbers and lots of the counting entries, and the
// audit trail never shows the parent's name. Mocked RPC client; no network. The RPCs themselves are tested in
// supabase/tests/student_registration (04_stamps.sql, 05_all_adults.sql, 07_lots_per_koefte.sql).
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/raffleModel.ts');
const R=await loadModule('../src/roleModel.ts');

const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return typeof answer==='function'?answer(name,args):answer}}};
const TENANT='t1';
const ONLINE={kind:'online',utmSource:'tiktok',utmMedium:'cpc',utmCampaign:'gewinnspiel-dez'};
const ADA={customerId:'c1',participantNumber:100,name:'Ada',underEighteen:false,status:'active',stamps:14,lots:15,counts:true,registeredAt:'2026-11-16T10:00:00Z',guardianOnsite:null,
 adultConfirmed:true,excludedAt:null,source:ONLINE};
const MIA={customerId:'c2',participantNumber:101,name:'Mia',underEighteen:true,status:'awaiting_guardian',stamps:1,lots:2,counts:false,registeredAt:'2026-11-16T11:00:00Z',guardianOnsite:null,
 adultConfirmed:false,excludedAt:null,source:{kind:'schueler',utmSource:null,utmMedium:null,utmCampaign:null}};
const KIM={customerId:'c3',participantNumber:102,name:'Kim',underEighteen:true,status:'active',stamps:0,lots:1,counts:true,registeredAt:null,
 guardianOnsite:{guardianName:'Eva Eltern',consentedOn:'2026-11-16',recordedAt:'2026-11-16T12:00:00Z',recordedBy:'owner@example.de'},
 adultConfirmed:false,excludedAt:null,source:{kind:'onsite',utmSource:null,utmMedium:null,utmCampaign:null}};

test('raffle overview: read defensively; only active entries count; source and totals per source',()=>{
 const o=M.toRaffleOverview({raffleOpen:true,closesAt:'2026-12-05T16:00:00Z',lotProducts:[{id:'k1',name:'Köfte im Brot'},{id:7}],stampProducts:[{id:'p1',name:'Schüler-Combo'},{name:'kaputt'}],
  totals:{participants:3,counting:2,lots:16},sources:[{...ONLINE,participants:2,counting:1},{kind:'weird',participants:'x'}],
  entries:[ADA,MIA,KIM,{customerId:'x',participantNumber:103,status:'won'},null,{...ADA,customerId:'c4',participantNumber:104,status:'excluded',counts:true,stamps:'x',lots:0,source:null}]});
 assert.deepEqual(o.entries.find(e=>e.customerId==='c1').source,ONLINE);
 assert.deepEqual(o.entries.find(e=>e.customerId==='c4').source,{kind:'schueler',utmSource:null,utmMedium:null,utmCampaign:null},'missing source: /schueler');
 assert.deepEqual(o.sources,[{...ONLINE,participants:2,counting:1},{kind:'schueler',utmSource:null,utmMedium:null,utmCampaign:null,participants:0,counting:0}]);
 assert.deepEqual(o.lotProducts,[{id:'k1',name:'Köfte im Brot'}]);
 assert.ok(!('maxStampLots' in o) && !('minOrderCents' in o),'no maximum, no minimum order value');
 assert.deepEqual(['online','onsite','schueler','order'].map(kind=>M.sourceLabel({kind,utmSource:null,utmMedium:null,utmCampaign:null})),['direkt','am Wagen','/schueler','automatisch (Bestellung)']);
 assert.equal(M.toRaffleEntry({...ADA,source:{kind:'order'}}).source.kind,'order','automatic entry with an order (202611251901)');
 assert.equal(M.sourceLabel(ONLINE),'tiktok · cpc · gewinnspiel-dez');
 assert.equal(M.sourceLabel({...ONLINE,utmMedium:null}),'tiktok · gewinnspiel-dez');
 assert.equal(M.toRaffleEntry({...ADA,status:'awaiting_adult',counts:true}).counts,false,'awaiting the 18+ confirmation never counts');
 assert.equal(o.entries.length,4,'malformed entries dropped');
 assert.deepEqual(o.stampProducts,[{id:'p1',name:'Schüler-Combo'}]);
 assert.deepEqual(o.totals,{participants:3,counting:2,lots:16});
 const excluded=o.entries.find(e=>e.customerId==='c4');
 assert.deepEqual([excluded.counts,excluded.stamps,excluded.lots],[false,0,1],'an excluded entry never counts');
 assert.deepEqual(o.entries.find(e=>e.customerId==='c3').guardianOnsite,KIM.guardianOnsite);
 assert.deepEqual(M.toRaffleOverview(null),{raffleOpen:false,closesAt:null,lotProducts:[],stampProducts:[],totals:{participants:0,counting:0,lots:0},sources:[],entries:[],objected:false});
 assert.equal(M.RAFFLE_ENTRY_LABELS.awaiting_guardian,'Wartet auf Eltern vor Ort');
 assert.equal(M.RAFFLE_ENTRY_LABELS.awaiting_adult,'Wartet auf 18+-Bestätigung');
});

test('the file for the draw: participant number and lots of the counting entries only, no name, e-mail, age or source',()=>{
 const csv=M.raffleCsv(M.toRaffleOverview({entries:[ADA,MIA,KIM]}));
 assert.equal(csv,'Teilnehmernummer;Lose\r\n100;15\r\n102;1\r\n');
 assert.doesNotMatch(csv,/Ada|Mia|Kim|Eva|unter|@|tiktok/);
 // The draw is on 05.12.2026 after the deadline (external random draw service): the file stays the same once it has passed.
 assert.equal(M.raffleCsv(M.toRaffleOverview({raffleOpen:false,closesAt:'2026-12-05T16:00:00Z',entries:[ADA,MIA,KIM]})),csv,'after the deadline');
});

test('the Lostopf-Liste for random.org: one line per lot of the counting entries, only the participant number',()=>{
 const AUTO={...ADA,customerId:'c5',participantNumber:105,name:'Otto',stamps:2,lots:3,adultConfirmed:false,source:{kind:'order'}};
 const EXCLUDED={...ADA,customerId:'c6',participantNumber:106,status:'excluded',counts:false,lots:4};
 const list=M.raffleLotList(M.toRaffleOverview({entries:[KIM,MIA,AUTO,EXCLUDED,{...ADA,lots:2}]}));
 assert.equal(list,'102\n105\n105\n105\n100\n100\n');
 assert.match(list,/^(\d+\n)+$/,'nothing but numbers, one per line, no header');
 assert.doesNotMatch(list,/Ada|Mia|Kim|Otto|Eva|@|tiktok|;/);
 const o=M.toRaffleOverview({entries:[ADA,MIA,KIM,AUTO]});
 assert.equal(M.raffleLotList(o).trim().split('\n').length,o.entries.filter(e=>e.counts).reduce((n,e)=>n+e.lots,0),'as many lines as lots in the draw');
 assert.equal(M.raffleLotList(M.toRaffleOverview({entries:[MIA]})),'','no counting entry: empty');
});

test('objection before an entry: the exclude call records it for an account without an entry, the panel reads it back',async()=>{
 const db=client((name,args)=>name==='list_student_raffle_v1'?{data:{entries:[],totals:{participants:0,counting:0,lots:0},objected:true},error:null}
  :{data:{customerId:args.p_customer_id,raffle:null,objected:args.p_excluded},error:null});
 assert.equal(await M.setRaffleExcluded(db,TENANT,'c9',true),true,'objection recorded');
 const o=await M.loadRaffle(db,TENANT,'c9');
 assert.equal(o.objected,true);
 assert.equal(o.entries.length,0);
 assert.equal(M.raffleLotList(o),'','no lot for an objection');
 assert.equal(await M.setRaffleExcluded(db,TENANT,'c9',false),false,'taken back');
 assert.deepEqual(db.calls,[
  ['set_raffle_excluded_v1',{p_tenant_id:TENANT,p_customer_id:'c9',p_excluded:true,p_source:'admin_ui'}],
  ['list_student_raffle_v1',{p_tenant_id:TENANT,p_source:'admin_ui',p_customer_id:'c9'}],
  ['set_raffle_excluded_v1',{p_tenant_id:TENANT,p_customer_id:'c9',p_excluded:false,p_source:'admin_ui'}],
 ]);
 assert.equal(M.toRaffleOverview({entries:[ADA]}).objected,false,'missing: none');
 assert.equal(M.toRaffleOverview({objected:'yes'}).objected,false,'read defensively');
});

test('raffle calls: documented payloads, errors in German',async()=>{
 const db=client(name=>name==='list_student_raffle_v1'?{data:{entries:[KIM]},error:null}
  :name==='set_student_guardian_onsite_v1'?{data:{customerId:'c2',guardianOnsite:{guardianName:'Eva',consentedOn:'2026-11-15',recordedAt:'2026-11-16T12:00:00Z'}},error:null}
  :name==='add_raffle_onsite_v1'?{data:{customerId:'c5',guardianOnsite:{guardianName:'Eva',consentedOn:'2026-11-17',recordedAt:'2026-11-17T12:00:00Z'}},error:null}
  :name==='set_raffle_excluded_v1'?{data:{customerId:'c1',raffle:null},error:null}
  :name==='set_raffle_lot_products_v1'?{data:{lotProducts:[{id:'k1',name:'Köfte im Brot'}]},error:null}
  :{data:{stampProducts:[{id:'p1',name:'Schüler Köftebrötchen'}]},error:null});
 assert.equal((await M.loadRaffle(db,TENANT)).entries.length,1);
 await M.loadRaffle(db,TENANT,'c3');
 const onsite=await M.setGuardianOnsite(db,TENANT,'c2',true,' Eva ','2026-11-15');
 assert.deepEqual(onsite,{guardianName:'Eva',consentedOn:'2026-11-15',recordedAt:'2026-11-16T12:00:00Z',recordedBy:null});
 await M.setGuardianOnsite(db,TENANT,'c2',false,'ignored','2026-11-15');
 assert.deepEqual(await M.setStampProducts(db,TENANT,['p1']),[{id:'p1',name:'Schüler Köftebrötchen'}]);
 assert.deepEqual(await M.setLotProducts(db,TENANT,['k1','k2']),[{id:'k1',name:'Köfte im Brot'}]);
 assert.deepEqual(db.calls,[
  ['list_student_raffle_v1',{p_tenant_id:TENANT,p_source:'admin_ui',p_customer_id:null}],
  ['list_student_raffle_v1',{p_tenant_id:TENANT,p_source:'admin_ui',p_customer_id:'c3'}],
  ['set_student_guardian_onsite_v1',{p_tenant_id:TENANT,p_customer_id:'c2',p_consent:true,p_guardian_name:'Eva',p_consented_on:'2026-11-15',p_source:'admin_ui'}],
  ['set_student_guardian_onsite_v1',{p_tenant_id:TENANT,p_customer_id:'c2',p_consent:false,p_guardian_name:null,p_consented_on:null,p_source:'admin_ui'}],
  ['set_student_stamp_products_v1',{p_tenant_id:TENANT,p_product_ids:['p1'],p_source:'admin_ui'}],
  ['set_raffle_lot_products_v1',{p_tenant_id:TENANT,p_product_ids:['k1','k2'],p_source:'admin_ui'}],
 ]);
 db.calls.length=0;
 assert.deepEqual(await M.addRaffleOnsite(db,TENANT,'c5',' Eva ','2026-11-17'),{guardianName:'Eva',consentedOn:'2026-11-17',recordedAt:'2026-11-17T12:00:00Z',recordedBy:null});
 await M.setRaffleExcluded(db,TENANT,'c1',true);
 await M.setRaffleExcluded(db,TENANT,'c1',false);
 assert.deepEqual(db.calls,[
  ['add_raffle_onsite_v1',{p_tenant_id:TENANT,p_customer_id:'c5',p_guardian_name:'Eva',p_consented_on:'2026-11-17',p_source:'admin_ui'}],
  ['set_raffle_excluded_v1',{p_tenant_id:TENANT,p_customer_id:'c1',p_excluded:true,p_source:'admin_ui'}],
  ['set_raffle_excluded_v1',{p_tenant_id:TENANT,p_customer_id:'c1',p_excluded:false,p_source:'admin_ui'}],
 ]);
 for(const [error,text] of [[{code:'22023',message:'consent not needed'},/Ab 18/],[{code:'22023',message:'invalid input'},/Namen des Elternteils/],
  [{code:'P0002',message:'raffle entry not found'},/nicht am Gewinnspiel/],[{code:'42501',message:'x'},/Nur Inhaber und Admins/],
  [{code:'22023',message:'no customer account'},/kein Kundenkonto/],[{code:'22023',message:'account not active'},/noch nicht aktiv/],
  [{code:'22023',message:'already registered'},/schon am Gewinnspiel/],[{code:'22023',message:'raffle closed'},/Teilnahmeschluss/],
  [{code:'P0002',message:'customer not found'},/Diesen Kunden gibt es nicht mehr/],
  [{code:'22023',message:'menu not allowed'},/Köfte im Brot im Menü zählt schon/],
  [{code:'PGRST202',message:'x'},/Datenbank-Update fehlt/]]){
  await assert.rejects(M.loadRaffle(client({data:null,error}),TENANT),err=>text.test(err.message),text);
 }
});

test('in-person consent form check and the German texts',()=>{
 assert.equal(M.onsiteProblem('Eva Eltern','2026-11-16','2026-11-16'),null);
 assert.match(M.onsiteProblem('  ','2026-11-16','2026-11-16'),/Namen des Elternteils/);
 assert.match(M.onsiteProblem('x'.repeat(121),'2026-11-16','2026-11-16'),/zu lang/);
 assert.match(M.onsiteProblem('Eva','2026-11-17','2026-11-16'),/nicht in der Zukunft/);
 assert.match(M.onsiteProblem('Eva','','2026-11-16'),/Datum/);
 assert.equal(M.onsiteMeta(KIM.guardianOnsite),'Erteilt am 16.11.2026 (Eva Eltern), eingetragen von owner@example.de');
 assert.equal(M.berlinToday(new Date('2026-11-16T23:30:00Z')),'2026-11-17','Berlin date, not UTC');
 assert.equal(M.day(null),'—');
});

test('audit trail: the in-person consent and the entry at the food truck with their date, never the parent\'s name; the exclusion',()=>{
 const who={actorRole:'owner',actorUserId:'u1',source:'admin_ui',createdAt:'2026-11-16T12:00:00Z'};
 const set=R.describeAuditEvent({...who,action:'student_raffle.guardian_onsite_set',target:'c2',previous:{consent:false},next:{consent:true,consentedOn:'2026-11-15'}});
 assert.match(set,/^Verlosung: Eltern-Zustimmung vor Ort eingetragen \(unterschrieben am 15\.11\.2026\)/);
 assert.match(R.describeAuditEvent({...who,action:'student_raffle.guardian_onsite_removed',target:'c2',previous:{},next:{}}),/zurückgenommen/);
 assert.match(R.describeAuditEvent({...who,action:'student_raffle.stamp_products_changed',target:'student_raffle',previous:{},next:{}}),/Schülerangebot-Produkte geändert/);
 assert.match(R.describeAuditEvent({...who,action:'student_raffle.lot_products_changed',target:'student_raffle',previous:{},next:{}}),/^Gewinnspiel: Köfte-im-Brot-Produkte für die Lose geändert/);
 assert.match(R.describeAuditEvent({...who,action:'student_raffle.onsite_added',target:'c5',previous:{entry:false},next:{entry:true,participantNumber:107,consentedOn:'2026-11-17'}}),
  /^Gewinnspiel: am Wagen eingetragen als Nr\. 107 \(unterschrieben am 17\.11\.2026\)/);
 assert.match(R.describeAuditEvent({...who,action:'student_raffle.excluded',target:'c1',previous:{excluded:false},next:{excluded:true}}),/^Gewinnspiel: Teilnehmer ausgeschlossen/);
 assert.match(R.describeAuditEvent({...who,action:'student_raffle.included',target:'c1',previous:{excluded:true},next:{excluded:false}}),/^Gewinnspiel: Teilnehmer wieder zugelassen/);
});
