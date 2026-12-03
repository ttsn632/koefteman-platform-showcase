// Usta in Angebote, Treueprogramm and Liefergebiet in the admin (src/changeAgentModel.ts): the status, which question
// goes where, the strict check of a proposal (only the area's own usta_* calls, never a tenant from outside), the call
// "Bestätigen" makes, owner-only deletes, stale and refusals as lines, the chat's storage. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/changeAgentModel.ts');
const k=await loadModule('../src/kitchenAgentModel.ts');
const errors=await loadModule('../src/changeAgentErrors.ts');
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',OTHER='bbbbbbbb-0000-4000-8000-00000000000b';
const proposal=over=>({area:'promotions',kind:'promotion.pause',title:'Angebot pausieren',subject:'Mittag 10 %',
 rows:[{label:'Status',before:'Läuft',after:'Aus (pausiert)'}],
 call:{fn:'usta_set_promotion_active_v1',args:{p_promotion_id:'dddddddd-0000-4000-8000-000000000001',p_active:false,p_expected:{name:'Mittag 10 %'}}},...over});

test('status: active with propose or read, else off',()=>{
 assert.deepEqual(m.parseChangeStatus({active:true,access:'propose',questions:true}),{active:true,propose:true,questions:true});
 assert.deepEqual(m.parseChangeStatus({active:true,access:'read',questions:false}),{active:true,propose:false,questions:false});
 assert.deepEqual(m.parseChangeStatus({active:false,reason:'agent_off'}),{active:false,propose:false,questions:false});
 assert.deepEqual(m.parseChangeStatus(null),{active:false,propose:false,questions:false});
});

test('which question goes where: offers, loyalty, delivery settings; orders, wait and delivery times stay with the orders',()=>{
 const cases=[['Welche Angebote laufen gerade?','promotions'],['Mach einen Coupon SOMMER5 mit 5 € Rabatt','promotions'],['Leg ein Angebot an','promotions'],
  ['Gutscheincode SOMMER5 anlegen','promotions'],['Wie läuft die Stempelkarte?','loyalty'],['Wie viele Prämien wurden eingelöst?','loyalty'],
  ['Liefern wir nach 10119?','delivery'],['Erhöhe die Liefergebühr in Nord auf 3 €','delivery'],['Wie groß ist das Liefergebiet?','delivery'],
  ['Was kostet die Liefergebühr?','delivery'],['Setz den Mindestbestellwert auf 20 €','delivery'],['Wie hoch ist der Mindestbestellwert?','delivery'],
  ['Wie lange ist die Wartezeit gerade?',null],['Wie ist die Lieferzeit heute?',null],['Wie viele Bestellungen hatten heute Rabatt?',null],
  ['Welche Bestellungen hatten einen Code?',null],['Was wurde heute bestellt?',null],['Mach die Wartezeit für Abholung 20 Minuten',null],
  ['Wann kommt die Lieferung von Nr. 34646?',null],['Welche Bestellungen warten?',null],['Rabatt bei #4711?',null]];
 for(const [q,want] of cases)assert.equal(m.changeAreaOfQuestion(q),want,q);
 for(const q of ['Wie lange ist die Wartezeit gerade?','Was wurde heute bestellt?','Rabatt bei #4711?'])assert.equal(m.isOrdersQuestion(q),true,q);
 for(const q of ['Wie hoch ist der Mindestbestellwert?','Liefern wir nach 10119?'])assert.equal(m.isOrdersQuestion(q),false,q);
});

test('an explicit settings phrase of these areas comes ahead of Statistiken and Öffnungszeiten; their other words do not',()=>{
 for(const q of ['Mindestbestellwert in Mitte auf 20 €','Wie läuft die Stempelkarte?','Erhöhe die Liefergebühr in Mitte auf 3 €','Wie groß ist das Liefergebiet?',
  'Gutscheincode SOMMER5 anlegen','Mach einen Coupon SOMMER5','Leg eine Aktion an: 10 % auf Köfte','Pausier die Aktion Mittagstisch',
  'Ändere das Angebot Mittag auf 15 %','Beende die Aktion Sommer','Aktion Sommer beenden','Angebot Mittag ändern'])assert.equal(m.isChangeSettingsQuestion(q),true,q);
 for(const q of ['Liefern wir an Heiligabend?','Liefern wir an Feiertagen?','Wie viel Umsatz pro PLZ?','Welche Aktion brachte den meisten Umsatz?',
  'Welche Angebote laufen gerade?','Wie viele Prämien wurden eingelöst?','Hat die Aktion den Umsatz verändert?',
  'Wie viel Umsatz brachte die beendete Aktion?','Welche Veränderung brachte das Angebot?','Wie lief die pausierte Aktion?'])assert.equal(m.isChangeSettingsQuestion(q),false,q);
});

test('a proposal is checked strictly: its area\'s calls only, p_ arguments only, never a tenant',()=>{
 assert.deepEqual(m.parseChangeProposal(proposal()),proposal());
 assert.equal(m.parseChangeProposal(proposal({call:{fn:'save_promotion_v1',args:{}}})),null,'not a wrapper');
 assert.equal(m.parseChangeProposal(proposal({call:{fn:'usta_save_delivery_settings_v1',args:{}}})),null,'another area\'s call');
 assert.equal(m.parseChangeProposal(proposal({call:{fn:'usta_set_promotion_active_v1',args:{p_tenant_id:OTHER}}})),null,'no tenant from the proposal');
 assert.equal(m.parseChangeProposal(proposal({call:{fn:'usta_set_promotion_active_v1',args:{tenant:'x'}}})),null);
 assert.equal(m.parseChangeProposal(proposal({kind:'loyalty.settings'})),null,'kind of another area');
 assert.equal(m.parseChangeProposal(proposal({rows:[]})),null);
 assert.equal(m.parseChangeProposal({...proposal(),area:'orders'}),null);
 const chat=m.parseChangeChat({answer:'Karte unten.',proposals:[proposal(),{bad:true},proposal(),proposal(),proposal()]});
 assert.equal(chat.proposals.length,2,'the first three only, the invalid one dropped');
 assert.equal(m.parseChangeChat({answer:''}),null);
});

test('"Bestätigen": the card\'s call with the person\'s tenant; deletes are locked for anyone but the owner',()=>{
 const card=m.changeCardOf(proposal(),'admin');
 assert.deepEqual(m.changeConfirmCall(TENANT,card),{fn:'usta_set_promotion_active_v1',args:{p_tenant_id:TENANT,...proposal().call.args}});
 const del=proposal({kind:'promotion.delete',title:'Angebot löschen',call:{fn:'usta_delete_promotion_v1',args:{p_promotion_id:'dddddddd-0000-4000-8000-000000000001',p_expected:{}}}});
 assert.equal(m.changeCardOf(del,'admin').locked,true);
 assert.equal(m.changeCardNote(m.changeCardOf(del,'admin')),'Löschen nimmt nur der Inhaber an.');
 assert.equal(m.changeCardOf(del,'owner').locked,undefined);
 assert.match(m.changeCardNote(m.changeCardOf(del,'owner')),/löscht/);
 assert.equal(m.changeCardOf(proposal({area:'delivery',kind:'delivery.zone.delete',call:{fn:'usta_save_delivery_settings_v1',args:{p_settings:{is_enabled:true,zones:[]},p_expected:{}}}}),'admin').locked,true);
});

test('refusals: stale (changed meanwhile), the wrapper\'s hints, the page\'s own messages for the RPC\'s errors',()=>{
 const card=m.changeCardOf(proposal(),'owner');
 assert.deepEqual(errors.changeError(card,{code:'40001',hint:'stale',message:'stale'}),{stale:true,message:''});
 assert.deepEqual(errors.changeError(card,{code:'P0002',message:'unknown promotion'}),{stale:true,message:''});
 assert.match(errors.changeError(card,{code:'42501',hint:'owner_only'}).message,/nur der Inhaber/);
 assert.match(errors.changeError(card,{code:'42501',hint:'agent_off'}).message,/ausgeschaltet/);
 assert.match(errors.changeError(card,{code:'22023',hint:'referral'}).message,/Empfehlungen/);
 assert.match(errors.changeError(card,{code:'23503',message:'promotion in use'}).message,/ausschalten statt löschen/);
 const zones=m.changeCardOf(proposal({area:'delivery',kind:'delivery.settings',call:{fn:'usta_save_delivery_settings_v1',args:{p_settings:{is_enabled:true,zones:[{name:'Mitte'},{name:'Nord'}]},p_expected:{}}}}),'owner');
 assert.match(errors.changeError(zones,{code:'22023',message:'duplicate',details:JSON.stringify({reason:'duplicate_postal_code',postal_code:'10119',zone:2,other_zone:1})}).message,
  /Die PLZ 10119 steht in Liefergebiet 1 \(„Mitte“\) und in Liefergebiet 2 \(„Nord“\)/);
 assert.match(errors.changeError(card,null).message,/nicht geklappt/);
});

test('storage: the card comes back with its state; a delete restored without its lock stays locked',()=>{
 const store=new Map();
 const storage={getItem:x=>store.get(x)??null,setItem:(x,v)=>store.set(x,v),removeItem:x=>store.delete(x),key:i=>[...store.keys()][i]??null,get length(){return store.size}};
 const del=proposal({kind:'promotion.delete',title:'Angebot löschen',call:{fn:'usta_delete_promotion_v1',args:{p_promotion_id:'dddddddd-0000-4000-8000-000000000001',p_expected:{}}}});
 const messages=[{kind:'user',id:'user-1',text:'Pausier Mittag'},{kind:'change',id:'change-1',change:{...m.changeCardOf(proposal(),'owner'),state:'confirmed',decidedAt:'12:01'}},
  {kind:'change',id:'change-2',change:m.changeCardOf(del,'admin')},{kind:'change',id:'change-3',change:m.changeCardOf(del,'owner')}];
 k.saveKitchenChat(storage,'chat',messages,new Map());
 const back=k.loadKitchenChat(storage,'chat').messages;
 assert.deepEqual(back.map(x=>x.kind),['user','change','change','change']);
 assert.deepEqual([back[1].change.state,back[1].change.decidedAt],['confirmed','12:01']);
 assert.equal(back[2].change.locked,true);assert.equal(back[3].change.locked,undefined);
 assert.equal(m.restoredChangeCard({proposal:del,state:'pending'}).locked,true,'no lock stored: locked');
 assert.equal(m.restoredChangeCard({proposal:{...proposal(),call:{fn:'usta_delete_promotion_v1',args:{p_tenant_id:OTHER}}},state:'pending'}),null);
});

test('a delivery card with about 90 new postcodes stays within the card\'s row check and is shown',async()=>{
 const delivery=await loadModule('../../../packages/agents/src/delivery.ts');
 const zid=n=>`90000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
 const nord=Array.from({length:20},(_,i)=>String(13300+i));
 const read={is_enabled:true,pickupMinutes:15,deliveryMinutes:40,zones:[
  {id:zid(1),name:'Mitte',delivery_fee_cents:250,minimum_order_cents:1500,is_active:true,sort_order:1,postal_codes:['10115','10117','10119']},
  {id:zid(2),name:'Nord mit einem sehr langen Namen für das Liefergebiet im Norden der Stadt',delivery_fee_cents:350,minimum_order_cents:1500,is_active:true,sort_order:2,postal_codes:[...nord,'13347']}]};
 const added=[...Array.from({length:70},(_,i)=>String(10120+i)),...nord];
 const steps=[{toolCalls:[{id:'t1',name:'propose_delivery_zone',input:{zone:'Z1',name:'',fee:'',minimum:'',active:'unchanged',addPostalCodes:added,removePostalCodes:['10117']}}]},{text:'Der Vorschlag steht unten.'}];
 let i=0;
 const model={model:'fake',async complete(){return {model:'fake',inputTokens:1,outputTokens:1,text:'',toolCalls:[],...steps[i++]}}};
 const result=await delivery.answerDeliveryQuestion({question:'Liefer nach 90 neuen PLZ',access:'propose',read:async()=>structuredClone(read),model,
  usage:{async allow(){return true},async record(){}},now:()=>new Date('2026-12-02T09:00:00Z')});
 assert.equal(result.ok,true);
 const [p]=result.proposals;
 assert.equal(p.call.args.p_settings.zones[0].postal_codes.length,92);
 const codes=p.rows.find(r=>r.label==='PLZ');
 assert.match(codes.after,/\(neu: 10120, .* \+ 84 weitere\) \(weg: 10117\)/);
 assert.match(p.rows.find(r=>r.label==='Wechselt hierher').before,/ \+ 17 weitere$/);
 assert.deepEqual(m.parseChangeProposal(structuredClone(p)),p);
});
