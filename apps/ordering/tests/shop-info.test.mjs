// Shop header info line (v2): opening text from the opening hours and acceptance status, pickup / delivery time and
// address, each part shown only when it is set. Mocked Supabase client, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

async function load(file){
 const js=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
}
const {openUntil,headerOpeningText}=await load('orderAcceptance.ts');
const {shopInfoItems,loadShopInfo,NO_SHOP_INFO}=await load('shopInfo.ts');

const tz='Europe/Berlin';
const week=(opens,closes)=>[1,2,3,4,5,6,7].map(weekday=>({weekday,is_closed:false,opens_at:opens,closes_at:closes}));
const status=(over={})=>({accepting_orders:true,state:'open',paused_until:null,next_opening_at:null,timezone:tz,...over});
// Friday 2026-10-09 (CEST, UTC+2).
const friday=hhmm=>new Date(`2026-10-09T${hhmm}:00+02:00`);

test('open during the day shows the closing time of today',()=>{
 assert.equal(openUntil(week('11:00:00','22:00:00'),tz,friday('14:00')),'22:00');
 assert.equal(headerOpeningText(status(),week('11:00:00','22:00:00'),friday('14:00')),'Geöffnet bis 22:00');
});
test('closing time is the end of the window, which is exclusive',()=>{
 assert.equal(openUntil(week('11:00:00','22:00:00'),tz,friday('21:59')),'22:00');
 assert.equal(openUntil(week('11:00:00','22:00:00'),tz,friday('22:00')),null);
 assert.equal(openUntil(week('11:00:00','22:00:00'),tz,friday('10:59')),null);
});
test('a service past midnight closes the next morning, before and after midnight',()=>{
 const late=week('17:00:00','02:00:00');
 assert.equal(openUntil(late,tz,friday('23:30')),'02:00');
 assert.equal(openUntil(late,tz,new Date('2026-10-10T01:15:00+02:00')),'02:00');
 assert.equal(openUntil(late,tz,new Date('2026-10-10T02:00:00+02:00')),null);
});
test('closing at midnight shows 00:00',()=>{
 assert.equal(openUntil(week('11:00:00','00:00:00'),tz,friday('23:00')),'00:00');
});
test("after midnight only yesterday's late window counts, also when today is closed",()=>{
 const hours=week('11:00:00','22:00:00');
 hours[4]={weekday:5,is_closed:false,opens_at:'18:00:00',closes_at:'03:00:00'}; // Friday night
 hours[5]={weekday:6,is_closed:true,opens_at:null,closes_at:null}; // Saturday closed
 assert.equal(openUntil(hours,tz,new Date('2026-10-10T02:30:00+02:00')),'03:00');
 assert.equal(openUntil(hours,tz,new Date('2026-10-10T12:00:00+02:00')),null);
});
test('the weekday is the one of the tenant timezone, not of the browser',()=>{
 const hours=week('11:00:00','22:00:00').map(h=>h.weekday===6?{...h,closes_at:'23:00:00'}:h);
 // 2026-10-09T22:30Z is Saturday 00:30 in Berlin but Friday in UTC: neither window is open in Berlin.
 assert.equal(openUntil(hours,tz,new Date('2026-10-09T22:30:00Z')),null);
 assert.equal(openUntil(hours,'UTC',new Date('2026-10-09T21:30:00Z')),'22:00');
});
test('accepting without a matching window falls back to "Jetzt geöffnet"',()=>{
 assert.equal(headerOpeningText(status(),[],friday('14:00')),'Jetzt geöffnet');
});
test('not accepting orders or an unknown status shows no opening part',()=>{
 const hours=week('11:00:00','22:00:00');
 assert.equal(headerOpeningText(status({accepting_orders:false,state:'closed',next_opening_at:'2026-10-10T09:00:00Z'}),hours,friday('23:00')),null);
 assert.equal(headerOpeningText(status({accepting_orders:false,state:'paused',next_opening_at:'2026-10-09T15:30:00Z'}),hours,friday('14:00')),null);
 assert.equal(headerOpeningText(null,hours,friday('14:00')),null);
});

test('info line shows every set part in prototype order',()=>{
 const info={...NO_SHOP_INFO,address:'Hauptstraße 21',pickupMinutes:15,deliveryMinutes:40,deliveryEnabled:true};
 assert.deepEqual(shopInfoItems(info,'Geöffnet bis 22:00').map(i=>i.text),['Geöffnet bis 22:00','Abholung ca. 15 Min.','Lieferung ca. 40 Min.','Hauptstraße 21']);
});
test('info line leaves out unset parts and delivery time while delivery is off',()=>{
 assert.deepEqual(shopInfoItems(NO_SHOP_INFO,null),[]);
 assert.deepEqual(shopInfoItems({...NO_SHOP_INFO,deliveryMinutes:40,deliveryEnabled:false,pickupMinutes:15},null).map(i=>i.icon),['pickup']);
});

function client(tables){
 const calls=[];
 return {calls,from(table){return{select(columns){calls.push({table,columns});const result=tables[table](columns);const q={eq:()=>q,maybeSingle:async()=>result,then:(ok,err)=>Promise.resolve(result).then(ok,err)};return q}}}};
}
test('loadShopInfo reads the tenant row, opening hours and delivery switch',async()=>{
 const hours=week('11:00:00','22:00:00');
 const info=await loadShopInfo(client({
  tenants:()=>({data:{address_line1:' Hauptstraße 21 ',pickup_minutes:15,delivery_minutes:40},error:null}),
  tenant_opening_hours:()=>({data:hours,error:null}),
  tenant_delivery_settings:()=>({data:{is_enabled:true},error:null}),
 }),'t1');
 assert.deepEqual(info,{hours,address:'Hauptstraße 21',pickupMinutes:15,deliveryMinutes:40,deliveryEnabled:true});
});
test('loadShopInfo keeps the address when the wait-time columns are missing and drops failed parts',async()=>{
 const c=client({
  tenants:columns=>columns.includes('pickup_minutes')?{data:null,error:{message:'column does not exist'}}:{data:{address_line1:'Hauptstraße 21'},error:null},
  tenant_opening_hours:()=>({data:null,error:{message:'x'}}),
  tenant_delivery_settings:()=>({data:null,error:null}),
 });
 assert.deepEqual(await loadShopInfo(c,'t1'),{hours:[],address:'Hauptstraße 21',pickupMinutes:null,deliveryMinutes:null,deliveryEnabled:false});
});

test('loadShopInfo leaves delivery unknown (null) when its read fails, so no "off" note is shown',async()=>{
 const c=client({
  tenants:()=>({data:{address_line1:'Hauptstraße 21'},error:null}),
  tenant_opening_hours:()=>({data:[],error:null}),
  tenant_delivery_settings:()=>({data:null,error:{message:'x'}}),
 });
 assert.equal((await loadShopInfo(c,'t1')).deliveryEnabled,null);
 assert.equal(NO_SHOP_INFO.deliveryEnabled,null);
});
