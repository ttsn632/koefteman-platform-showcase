// D3 storefront handling of the order-acceptance pause, with a mocked Supabase client (no network).
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/orderAcceptance.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {loadOrderAcceptance,watchOrderAcceptance,orderAcceptanceNotice,formatNextOpening,isClosedOrderError,blocksOrders,recheckAfterClosedRejection}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const tenantId='22222222-2222-4222-8222-222222222222';
// Friday 2026-10-09 14:00 in Berlin (CEST, UTC+2).
const now=new Date('2026-10-09T12:00:00Z');
const status=(over={})=>({accepting_orders:false,state:'paused',paused_until:null,next_opening_at:null,timezone:'Europe/Berlin',...over});
function client(responses){
 const calls=[];
 return {calls,rpc:async(name,args)=>{calls.push({name,args});return responses[name]??{data:null,error:{message:'missing'}}}};
}

test('accepting tenant shows no notice',()=>{
 assert.equal(orderAcceptanceNotice(status({accepting_orders:true,state:'open'}),now),null);
 assert.equal(orderAcceptanceNotice(null,now),null);
});
test('pause shows message and resume time today in tenant timezone',()=>{
 const notice=orderAcceptanceNotice(status({paused_until:'2026-10-09T15:30:00Z',next_opening_at:'2026-10-09T15:30:00Z'}),now);
 assert.deepEqual(notice,{title:'Wir nehmen gerade keine Bestellungen an.',detail:'Bestellungen sind wieder heute um 17:30 Uhr möglich.'});
});
test('closed today shows next opening tomorrow',()=>{
 const notice=orderAcceptanceNotice(status({state:'closed_today',paused_until:'2026-10-10T09:00:00Z',next_opening_at:'2026-10-10T09:00:00Z'}),now);
 assert.equal(notice.title,'Heute nehmen wir keine Bestellungen mehr an.');
 assert.equal(notice.detail,'Bestellungen sind wieder morgen um 11:00 Uhr möglich.');
});
test('outside opening hours names the weekday of a later opening',()=>{
 const notice=orderAcceptanceNotice(status({state:'closed',next_opening_at:'2026-10-13T09:00:00Z'}),now);
 assert.equal(notice.title,'Wir haben gerade geschlossen.');
 assert.equal(notice.detail,'Bestellungen sind wieder am Dienstag, 13.10., um 11:00 Uhr möglich.');
});
test('missing next opening falls back to the opening-hours hint',()=>{
 assert.equal(orderAcceptanceNotice(status({state:'closed'}),now).detail,'Bestellungen sind während unserer Öffnungszeiten möglich.');
});
test('next opening is formatted in the tenant timezone, not the browser timezone',()=>{
 assert.equal(formatNextOpening('2026-10-09T15:30:00Z','America/New_York',now),'heute um 11:30 Uhr');
 // 23:30 UTC is still Friday in New York but already Saturday in Berlin.
 assert.equal(formatNextOpening('2026-10-09T23:30:00Z','America/New_York',now),'heute um 19:30 Uhr');
 assert.equal(formatNextOpening('2026-10-09T23:30:00Z','Europe/Berlin',now),'morgen um 01:30 Uhr');
 // DST end in Berlin on Sunday 2026-10-25: 11:00 local is 10:00 UTC.
 assert.equal(formatNextOpening('2026-10-25T10:00:00Z','Europe/Berlin',new Date('2026-10-24T12:00:00Z')),'morgen um 11:00 Uhr');
});
test('status is loaded from the public status RPC',async()=>{
 const value=status({state:'closed_today'});
 const supabase=client({get_order_acceptance_status_v1:{data:value,error:null}});
 assert.deepEqual(await loadOrderAcceptance(supabase,tenantId),value);
 assert.deepEqual(supabase.calls,[{name:'get_order_acceptance_status_v1',args:{p_tenant_id:tenantId}}]);
});
test('an unavailable status RPC yields unknown status that neither blocks nor shows a closed notice',async()=>{
 const broken=client({});
 const result=await loadOrderAcceptance(broken,tenantId);
 assert.equal(result,null);
 assert.deepEqual(broken.calls.map(c=>c.name),['get_order_acceptance_status_v1']);
 assert.equal(blocksOrders(result),false);
 assert.equal(orderAcceptanceNotice(result,now),null);
});
test('a watched status lifts the block once the pause ends, without a reload',async()=>{
 mock.timers.enable({apis:['setInterval']});
 try{
  let paused=true;
  const supabase={rpc:async()=>({data:paused?status({paused_until:'2026-10-09T15:30:00Z'}):status({accepting_orders:true,state:'open'}),error:null})};
  const seen=[];
  const stop=watchOrderAcceptance(supabase,tenantId,s=>seen.push(s));
  await new Promise(setImmediate);
  assert.equal(blocksOrders(seen.at(-1)),true);
  paused=false;
  mock.timers.tick(60000);
  await new Promise(setImmediate);
  assert.equal(blocksOrders(seen.at(-1)),false);
  stop();
  mock.timers.tick(60000);
  await new Promise(setImmediate);
  assert.equal(seen.length,2);
 }finally{mock.timers.reset()}
});
test('submit is blocked only once the tenant is known not to accept orders',()=>{
 assert.equal(blocksOrders(null),false);
 assert.equal(blocksOrders(status({accepting_orders:true,state:'open'})),false);
 for(const state of ['paused','closed_today','closed'])assert.equal(blocksOrders(status({state})),true,state);
});
test('a re-check before submit sees a pause set after the page was loaded',async()=>{
 let paused=false;
 const supabase={rpc:async()=>({data:paused?status():status({accepting_orders:true,state:'open'}),error:null})};
 assert.equal(blocksOrders(await loadOrderAcceptance(supabase,tenantId)),false);
 paused=true;
 assert.equal(blocksOrders(await loadOrderAcceptance(supabase,tenantId)),true);
});
test('only the order RPC closed rejection is treated as a pause',()=>{
 assert.equal(isClosedOrderError({message:'Restaurant is currently closed',code:'P0001'}),true);
 for(const error of [null,undefined,{message:'Cart is empty'},{message:'restaurant is currently closed'},'Restaurant is currently closed'])
  assert.equal(isClosedOrderError(error),false,String(error?.message??error));
});
test('a closed rejection always gives feedback: the notice when the refetch blocks, otherwise an error',async()=>{
 const paused=status({paused_until:'2026-10-09T15:30:00Z',next_opening_at:'2026-10-09T15:30:00Z'});
 const blocked=await recheckAfterClosedRejection(client({get_order_acceptance_status_v1:{data:paused,error:null}}),tenantId);
 assert.deepEqual(blocked,{status:paused,error:''});
 assert.notEqual(orderAcceptanceNotice(blocked.status,now),null);
 const unknown=await recheckAfterClosedRejection(client({}),tenantId);
 assert.deepEqual(unknown,{status:null,error:'Wir haben gerade geschlossen. Bitte versuche es gleich noch einmal.'});
 const open=status({accepting_orders:true,state:'open'});
 const raced=await recheckAfterClosedRejection(client({get_order_acceptance_status_v1:{data:open,error:null}}),tenantId);
 assert.deepEqual(raced,{status:open,error:'Wir haben gerade geschlossen. Bitte versuche es gleich noch einmal.'});
});
