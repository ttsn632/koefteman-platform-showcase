// DEV-011 admin delivery settings: request shape, amount parsing and the texts shown for server validation errors
// (no network; save_delivery_settings_v1 is mocked with PostgREST-shaped responses).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/deliverySettingsModel.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const model=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const tenantId='22222222-2222-4222-8222-222222222222';
const zone1='d1100000-0000-4000-8000-0000000001a1';
const zone2='d1100000-0000-4000-8000-0000000001a2';
// The D-13 form: 10119 moved from "Nord" (zone 2) into "Mitte" (zone 1).
const form=[
 {id:zone1,name:' Mitte ',postal_codes:'10115, 10117,10119',delivery_fee:'2,50',minimum_order:'15',is_active:true},
 {id:zone2,name:'Nord',postal_codes:'10178',delivery_fee:'4',minimum_order:'20,00 €',is_active:true},
];
const saved={is_enabled:true,zones:[
 {id:zone1,name:'Mitte',delivery_fee_cents:250,minimum_order_cents:1500,is_active:true,sort_order:0,postal_codes:['10115','10117','10119']},
 {id:zone2,name:'Nord',delivery_fee_cents:400,minimum_order_cents:2000,is_active:true,sort_order:1,postal_codes:['10178']},
]};
const rpcError=(code,details,message='refused')=>({rpc:async()=>({data:null,error:{code,message,details:details&&JSON.stringify(details)}})});

test('amounts are parsed strictly; unparsable input is never saved as 0',()=>{
 for(const [input,cents] of [['2,50',250],['2.5',250],['2',200],['2 €',200],['20,00 €',2000],['',0],['  ',0],['0',0]])assert.equal(model.parseAmount(input),cents,input);
 for(const input of ['abc','-1','2,505','2,50,0','1e3','2 50'])assert.equal(model.parseAmount(input),null,input);
 assert.equal(model.euros(250),'2,50');assert.equal(model.euros(1500),'15');assert.equal(model.euros(0),'0');
});
test('postal codes split on commas, semicolons and line breaks, trimmed and deduplicated, inner spaces kept',()=>{
 assert.deepEqual(model.postalCodes(' 10115, 10117;10115\nW1D 3QF ,, '),['10115','10117','W1D 3QF']);
});
test('the whole configuration goes into one request with source admin_ui, in display order',()=>{
 const {request,error}=model.buildRequest(tenantId,true,form);
 assert.equal(error,null);
 assert.deepEqual(request,{p_tenant_id:tenantId,p_source:'admin_ui',p_settings:{is_enabled:true,zones:[
  {id:zone1,name:'Mitte',delivery_fee_cents:250,minimum_order_cents:1500,is_active:true,postal_codes:['10115','10117','10119']},
  {id:zone2,name:'Nord',delivery_fee_cents:400,minimum_order_cents:2000,is_active:true,postal_codes:['10178']}]}});
});
test('saving is exactly one save_delivery_settings_v1 call and shows the saved configuration',async()=>{
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});return {data:saved,error:null}}};
 assert.deepEqual(await model.saveDeliverySettings(db,tenantId,true,true,form),{settings:saved,error:null});
 assert.equal(calls.length,1);assert.equal(calls[0].name,'save_delivery_settings_v1');
 assert.deepEqual(model.toForm(saved),{isEnabled:true,zones:[
  {id:zone1,name:'Mitte',postal_codes:'10115, 10117, 10119',delivery_fee:'2,50',minimum_order:'15',is_active:true},
  {id:zone2,name:'Nord',postal_codes:'10178',delivery_fee:'4',minimum_order:'20',is_active:true}]});
});
test('an unparsable amount is shown before anything is sent',async()=>{
 const calls=[];
 const db={rpc:async(name)=>{calls.push(name);return {data:saved,error:null}}};
 const bad=[form[0],{...form[1],delivery_fee:'vier'}];
 assert.deepEqual(await model.saveDeliverySettings(db,tenantId,true,true,bad),
  {settings:null,error:'Liefergebiet 2 („Nord“): Die Liefergebühr ist kein gültiger Betrag (z. B. 2,50).'});
 const badMinimum=[{...form[0],minimum_order:'15 Euro'}];
 assert.equal((await model.saveDeliverySettings(db,tenantId,true,true,badMinimum)).error,
  'Liefergebiet 1 („Mitte“): Der Mindestbestellwert ist kein gültiger Betrag (z. B. 15,00).');
 assert.deepEqual(calls,[]);
});
test('server validation errors are shown with the zone, the postal code and that nothing was saved',async()=>{
 const cases=[
  [{reason:'duplicate_postal_code',zone:2,postal_code:'10119',other_zone:1},'Die PLZ 10119 steht in Liefergebiet 1 („Mitte“) und in Liefergebiet 2 („Nord“). Eine PLZ darf nur in einem Liefergebiet vorkommen. Es wurde nichts gespeichert.'],
  [{reason:'empty_active_zone',zone:2},'Liefergebiet 2 („Nord“): Ein aktives Liefergebiet braucht mindestens eine PLZ. Es wurde nichts gespeichert.'],
  [{reason:'missing_name',zone:1},'Liefergebiet 1 („Mitte“): Bitte einen Namen eingeben. Es wurde nichts gespeichert.'],
  [{reason:'invalid_fee',zone:2},'Liefergebiet 2 („Nord“): Die Liefergebühr ist kein gültiger Betrag. Es wurde nichts gespeichert.'],
  [{reason:'invalid_minimum',zone:1},'Liefergebiet 1 („Mitte“): Der Mindestbestellwert ist kein gültiger Betrag. Es wurde nichts gespeichert.'],
  [{reason:'no_active_zone'},'Lieferung ist eingeschaltet, aber kein Liefergebiet ist aktiv. Aktiviere ein Liefergebiet oder schalte die Lieferung aus. Es wurde nichts gespeichert.'],
  [{reason:'invalid_zone_id',zone:2},'Liefergebiet 2 („Nord“) gibt es so nicht mehr. Bitte die Seite neu laden. Es wurde nichts gespeichert.'],
 ];
 for(const [detail,text] of cases){
  assert.deepEqual(await model.saveDeliverySettings(rpcError('22023',detail),tenantId,true,true,form),{settings:null,error:text},detail.reason);
 }
 const unnamed=[{...form[0],name:''}];
 assert.equal((await model.saveDeliverySettings(rpcError('22023',{reason:'missing_name',zone:1}),tenantId,true,true,unnamed)).error,
  'Liefergebiet 1: Bitte einen Namen eingeben. Es wurde nichts gespeichert.');
});
test('limit errors show the limits from the server message instead of repeating them',async()=>{
 const cases=[
  [{reason:'name_too_long',zone:1},'Zone 1 name is longer than 100 characters','Liefergebiet 1 („Mitte“): Zone 1 name is longer than 100 characters. Es wurde nichts gespeichert.'],
  [{reason:'invalid_postal_code',zone:1,postal_code:'10;17'},'Zone 1 has an invalid postal code 10;17 (letters, digits, spaces and hyphens, at most 16 characters)','Liefergebiet 1 („Mitte“): „10;17“ ist keine gültige PLZ. Zone 1 has an invalid postal code 10;17 (letters, digits, spaces and hyphens, at most 16 characters). Es wurde nichts gespeichert.'],
  [{reason:'invalid_postal_code',zone:2},'Zone 2 has an invalid postal code (empty) (letters, digits, spaces and hyphens, at most 16 characters)','Liefergebiet 2 („Nord“): Eine PLZ ist leer. Zone 2 has an invalid postal code (empty) (letters, digits, spaces and hyphens, at most 16 characters). Es wurde nichts gespeichert.'],
  [{reason:'too_many_postal_codes',zone:1},'Zone 1 has more than 7 postal codes','Liefergebiet 1 („Mitte“): Zone 1 has more than 7 postal codes. Es wurde nichts gespeichert.'],
  [{reason:'too_many_zones'},'At most 3 delivery zones are allowed','At most 3 delivery zones are allowed. Es wurde nichts gespeichert.'],
 ];
 for(const [detail,message,text] of cases){
  assert.equal((await model.saveDeliverySettings(rpcError('22023',detail,message),tenantId,true,true,form)).error,text,detail.reason);
 }
});
test('permission, unknown and network errors never show raw database text',async()=>{
 assert.equal((await model.saveDeliverySettings(rpcError('42501',null,'Only owners and admins of an active restaurant may do this'),tenantId,true,true,form)).error,
  'Liefereinstellungen dürfen nur Inhaber und Admins eines aktiven Betriebs ändern. Es wurde nichts gespeichert.');
 assert.equal((await model.saveDeliverySettings(rpcError('22023',null,'Invalid source'),tenantId,true,true,form)).error,
  'Die Liefereinstellungen konnten nicht gespeichert werden. Bitte erneut versuchen. Es wurde nichts gespeichert.');
 assert.equal((await model.saveDeliverySettings(rpcError('',null,'TypeError: Failed to fetch'),tenantId,true,true,form)).error,
  'Die Liefereinstellungen konnten nicht gespeichert werden. Bitte erneut versuchen. Es wurde nichts gespeichert.');
});
test('loading reads the configuration through get_delivery_settings_v1',async()=>{
 const calls=[];
 assert.deepEqual(await model.loadDeliverySettings({rpc:async(name,args)=>{calls.push({name,args});return {data:saved,error:null}}},tenantId),{settings:saved,error:null});
 assert.deepEqual(calls,[{name:'get_delivery_settings_v1',args:{p_tenant_id:tenantId}}]);
 assert.deepEqual(await model.loadDeliverySettings(rpcError('42501'),tenantId),{settings:null,error:'Die Liefereinstellungen konnten nicht geladen werden.'});
});
test('a save before the configuration has loaded (still loading or the load failed) sends nothing, so it cannot wipe the zones',async()=>{
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});return name==='get_delivery_settings_v1'?{data:null,error:{code:'',message:'TypeError: Failed to fetch'}}:{data:{is_enabled:false,zones:[]},error:null}}};
 const {settings}=await model.loadDeliverySettings(db,tenantId);
 assert.equal(settings,null);
 assert.deepEqual(await model.saveDeliverySettings(db,tenantId,settings!==null,false,[]),
  {settings:null,error:'Die Liefereinstellungen sind noch nicht geladen. Bitte neu laden. Es wurde nichts gespeichert.'});
 assert.deepEqual(calls.map(call=>call.name),['get_delivery_settings_v1']);
});
