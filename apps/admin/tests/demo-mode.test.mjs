// Vorführ-Modus and the seller in the admin (docs/VORFUEHRMODUS.md): the role model, the switch's model, every board's
// order read through list_orders_v1, the realtime merge that never takes a customer value and the print path that does.
// The masking itself is proven in the database (supabase/tests/demo_mode). Stubs only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const roles=await loadModule('../src/roleModel.ts');
const demo=await loadModule('../src/demoModeModel.ts');
const reads=await loadModule('../src/orderReads.ts');
const display=await loadModule('../src/orderDisplay.ts');
const orderModel=await loadModule('../src/orderModel.ts');
const overview=await loadModule('../src/overviewModel.ts');
const tenantId='22222222-2222-4222-8222-222222222222';

test('the seller looks only: boards and overview, no Theke, no settings, no team, no action',()=>{
 assert.ok(roles.isRole('seller'));
 assert.equal(roles.ROLE_LABELS.seller,'Verkäufer (nur lesen)');
 assert.deepEqual(roles.viewsForRole('seller'),['overview','orders','kitchen','delivery']);
 assert.ok(roles.isReadOnlyRole('seller'));
 for(const role of ['owner','admin','staff','cashier','kitchen','driver'])assert.equal(roles.isReadOnlyRole(role),false,role);
 assert.equal(roles.canAcceptOrders('seller'),false);
 assert.equal(roles.canConfirmPayments('seller'),false);
 assert.equal(roles.canMarkDeliverySeen('seller'),false);
 assert.equal(roles.canReadOrderReceipt('seller','pickup'),false);
 assert.equal(roles.isManager('seller'),false);
 assert.ok(overview.seesRevenue('seller'),'revenue and workflows stay visible');
});

test('only owners hand out, change or take away the seller role',()=>{
 assert.ok(roles.assignableRoles('owner').includes('seller'));
 assert.deepEqual(roles.assignableRoles('admin'),['admin','staff','cashier','kitchen','driver']);
 const seller={userId:'u',email:null,role:'seller',createdAt:'',isSelf:false};
 assert.equal(roles.canChangeMember('admin',seller),false);
 assert.equal(roles.canChangeMember('owner',seller),true);
 assert.equal(roles.canManageInvitation('admin',{role:'seller'}),false);
 assert.equal(roles.canManageInvitation('owner',{role:'seller'}),true);
 assert.equal(roles.canManageInvitation('admin',{role:'staff'}),true);
 assert.match(roles.teamErrorMessage({code:'42501',message:'Only owners may grant or change the seller role'}),/Verkäufer/);
 assert.match(roles.invitationErrorMessage({code:'42501',hint:'seller_role'}),/Verkäufer/);
 assert.match(roles.describeAuditEvent({id:'1',created_at:'',actor_role:'owner',source:'admin_ui',action:'demo_mode.updated',target:'demo_mode',
  previous:{isEnabled:'false'},next:{isEnabled:'true'}}),/^Vorführ-Modus eingeschaltet \(Inhaber via Admin\)$/);
});

test('the switch: read, banner per person, owner-only refusal in words',async()=>{
 assert.deepEqual(demo.parseDemoMode({enabled:true,masked:true,canChange:true,updatedAt:'2026-12-02T10:00:00Z'}),
  {enabled:true,masked:true,canChange:true,updatedAt:'2026-12-02T10:00:00Z'});
 assert.deepEqual(demo.parseDemoMode({enabled:false,masked:true}),{enabled:false,masked:true,canChange:false,updatedAt:null},'a seller: masked although off');
 assert.equal(demo.parseDemoMode({masked:true}),null);
 assert.equal(demo.parseDemoMode(null),null);
 assert.equal(demo.demoBanner({enabled:false,masked:false,canChange:true,updatedAt:null},false),null);
 assert.equal(demo.demoBanner({enabled:true,masked:true,canChange:true,updatedAt:null},false),demo.DEMO_BANNER_TEXT);
 assert.equal(demo.demoBanner(null,true),demo.SELLER_BANNER_TEXT,'the seller always gets its strip');
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push([name,args]);return name==='get_tenant_demo_mode_v1'?{data:null,error:{code:'PGRST202'}}
  :{data:null,error:{code:'42501',hint:'owner_only'}}}};
 assert.equal(await demo.loadDemoMode(db,tenantId),null,'no migration yet: no banner, nothing breaks');
 const set=await demo.setDemoMode(db,tenantId,true);
 assert.deepEqual(set,{mode:null,error:'Nur Inhaber eines aktiven Betriebs schalten den Vorführ-Modus.'});
 assert.deepEqual(calls[1],['set_tenant_demo_mode_v1',{p_tenant_id:tenantId,p_enabled:true,p_source:'admin_ui'}]);
});

// A PostgREST builder stub that records the calls and answers like the server.
function builder(log,answer){
 const q={then:(ok,fail)=>Promise.resolve(answer()).then(ok,fail)};
 for(const m of ['select','eq','in','gte','lt','or','order','limit','maybeSingle'])q[m]=(...a)=>{log.push([m,...a]);return q};
 return q;
}

test('every board reads its orders through list_orders_v1, with columns, window and filters as on the table',async()=>{
 const log=[];
 const db={rpc:(name,args)=>{log.push(['rpc',name,args]);return builder(log,()=>({data:[{id:'o1',customer_name:'M***'}],error:null}))},
  from:t=>{throw new Error('the table must not be read: '+t)}};
 const r=await reads.readOrders(db,tenantId,'id,customer_name',{since:'2026-12-02T00:00:00Z',limit:500},q=>q.or('status.eq.new').order('created_at'));
 assert.deepEqual(r,{data:[{id:'o1',customer_name:'M***'}],error:null});
 assert.deepEqual(log,[['rpc','list_orders_v1',{p_tenant_id:tenantId,p_order_ids:null,p_since:'2026-12-02T00:00:00Z',p_until:null,p_limit:500,p_open_only:false}],
  ['select','id,customer_name'],['or','status.eq.new'],['order','created_at']]);
 const one=await reads.readOrder(db,tenantId,'id',  'o1');
 assert.deepEqual(one,{data:{id:'o1',customer_name:'M***'},error:null});
});

// The new-order alarm (useNewOrderAlerts.tsx), mounted with a stub that answers list_orders_v1 as the database does with
// p_open_only: the open orders oldest first, chosen before the limit.
test('the new-order alarm asks list_orders_v1 for the open orders, oldest first, never the table',async()=>{
 const {mountFunction,srcModule}=await import('./mount-shell.mjs');
 const {useNewOrderAlerts}=await srcModule('useNewOrderAlerts.tsx');
 const log=[];
 const old={id:'old',order_number:1,status:'new',order_type:'pickup',payment_method:'cash',payment_status:'pending',created_at:'2026-11-01T10:00:00Z',customer_name:'M***',total_cents:900,delivery_seen_at:null};
 const db={rpc:(name,args)=>{log.push(['rpc',name,args]);
   if(name==='list_orders_v1')return builder(log,()=>({data:args.p_open_only?[old]:[],error:null}));
   return Promise.resolve({data:null,error:{code:'PGRST202'}})},
  from:t=>{throw new Error('the table must not be read: '+t)},
  channel:()=>({on(){return this},subscribe(){return this}}),removeChannel:async()=>{}};
 const ref={};
 function Harness(props){ref.alerts=useNewOrderAlerts(props);return null}
 const page=await mountFunction(Harness,{db,tenantId,enabled:true,watchNewOrders:true,watchDeliveries:true});
 try{
  const read=log.find(c=>c[0]==='rpc'&&c[1]==='list_orders_v1');
  assert.equal(read[2].p_open_only,true);
  assert.equal(read[2].p_tenant_id,tenantId);
  assert.deepEqual(log.slice(log.indexOf(read)+1,log.indexOf(read)+5).map(c=>c[0]),['select','or','order','limit']);
  assert.deepEqual(ref.alerts.newOrders.map(o=>o.id),['old'],'an order older than the newest ones still rings');
 }finally{await page.done()}
});

test('openOnly before the migration: the table with the same selection, oldest first',async()=>{
 const log=[];
 const db={rpc:()=>builder(log,()=>({data:null,error:{code:'PGRST202',message:'Could not find the function'}})),
  from:t=>{log.push(['from',t]);return builder(log,()=>({data:[],error:null}))}};
 await reads.readOrders(db,tenantId,'id',{openOnly:true,limit:500});
 assert.deepEqual(log.slice(log.findIndex(c=>c[0]==='from')),[['from','orders'],['select','id'],['eq','tenant_id',tenantId],
  ['or','status.eq.new,and(order_type.eq.delivery,status.eq.ready,delivery_seen_at.is.null)'],
  ['order','created_at',{ascending:true}],['order','id',{ascending:true}],['limit',500]]);
});

test('before the migration the table is read as before (no Vorführ-Modus, no seller yet)',async()=>{
 const log=[];
 const db={rpc:()=>builder(log,()=>({data:null,error:{code:'PGRST202',message:'Could not find the function'}})),
  from:t=>{log.push(['from',t]);return builder(log,()=>({data:[{id:'o2'}],error:null}))}};
 const r=await reads.readOrders(db,tenantId,'*',{ids:['o2'],until:'2026-12-03T00:00:00Z'});
 assert.deepEqual(r.data,[{id:'o2'}]);
 assert.deepEqual(log.slice(log.findIndex(c=>c[0]==='from')),[['from','orders'],['select','*'],['eq','tenant_id',tenantId],['in','id',['o2']],
  ['lt','created_at','2026-12-03T00:00:00Z'],['order','created_at',{ascending:false}],['order','id',{ascending:false}],['limit',150]]);
 const refused=await reads.readOrders({rpc:()=>builder([],()=>({data:null,error:{code:'42501',message:'not a member'}})),from:()=>{throw new Error('no fallback on a refusal')}},tenantId,'*');
 assert.equal(refused.error.code,'42501','a refusal is passed on, never answered from the table');
});

test('the table is read only when list_orders_v1 and the switch are both absent, never for a masked person',async()=>{
 const absent=async demo=>{
  const log=[];
  const db={rpc:(name,args)=>{log.push(['rpc',name,args]);
    return builder(log,()=>name==='list_orders_v1'?{data:null,error:{code:'PGRST202',message:'Could not find the function'}}:demo)},
   from:t=>{log.push(['from',t]);return builder(log,()=>({data:[{id:'o9',customer_name:'Maria Muster'}],error:null}))}};
  return {r:await reads.readOrders(db,tenantId,'id,customer_name'),log};
 };
 const none=await absent({data:null,error:{code:'PGRST202'}});
 assert.deepEqual(none.r,{data:[{id:'o9',customer_name:'Maria Muster'}],error:null},'no migration at all: the table as before');
 assert.deepEqual(none.log.find(c=>c[0]==='rpc'&&c[1]==='get_tenant_demo_mode_v1'),['rpc','get_tenant_demo_mode_v1',{p_tenant_id:tenantId}]);
 const off=await absent({data:{enabled:false,masked:false,canChange:true},error:null});
 assert.equal(off.r.error,null,'switch read, real data for this person: the table');
 for(const [label,demo] of [['masked',{data:{enabled:true,masked:true,canChange:true},error:null}],
   ['seller',{data:{enabled:false,masked:true,canChange:false},error:null}],
   ['switch not readable',{data:null,error:{code:'42501',message:'not a member'}}],
   ['no answer',{data:null,error:null}]]){
  const {r,log}=await absent(demo);
  assert.equal(r.error?.code,'PGRST202',label+': the read error is shown');
  assert.equal(r.data,null,label);
  assert.ok(!log.some(c=>c[0]==='from'),label+': the table is never read');
 }
 const log=[];
 const r=await reads.readOrders({rpc:(name)=>{log.push(name);return builder([],()=>({data:null,error:{code:'42883',message:'function demo_mask_order does not exist'}}))},
  from:()=>{throw new Error('no fallback on 42883')}},tenantId,'*');
 assert.equal(r.error.code,'42883','a function missing inside list_orders_v1 is an error, not a reason to read the table');
 assert.deepEqual(log,['list_orders_v1']);
});

test('a realtime change never brings a customer value onto a masked board',()=>{
 const masked={id:'a',status:'confirmed',customer_name:'M***',customer_phone:'+49 *** ** 12',customer_email:'***@***',notes:'Hinweis ausgeblendet · 18:30',
  delivery_address:{address_line1:'Straße ausgeblendet',postal_code:'10***',city:'Berlin',masked:true},contact_email_key:null,contact_phone_key:null,order_items:[{id:'i'}]};
 const after=display.mergeLiveOrderRow([masked],{eventType:'UPDATE',new:{id:'a',status:'ready',customer_name:'Mehmet Yılmaz',customer_phone:'0176 1234 5612',
  customer_email:'mehmet@example.invalid',notes:'Bitte bei Müller klingeln, 18:30',delivery_address:{address_line1:'Teststraße 1'},contact_email_key:'k',contact_phone_key:'p'}});
 assert.equal(after[0].status,'ready','the operational change is applied at once');
 for(const field of reads.CUSTOMER_ORDER_FIELDS)assert.deepEqual(after[0][field],masked[field],field);
 assert.deepEqual(after[0].order_items,[{id:'i'}]);
 assert.equal(display.requestedPickupTime({...masked,order_type:'pickup',channel:'phone',created_at:'2026-12-02T17:00:00Z'}),'18:30','the kitchen still plans by the pickup time');
});

test('masked phone and address build no call or navigation link',()=>{
 assert.equal(orderModel.isMaskedPhone('+49 *** ** 12'),true);
 assert.equal(orderModel.isMaskedPhone('0176 1234 5612'),false);
 assert.equal(orderModel.isMaskedPhone(null),false);
 assert.equal(orderModel.isMaskedAddress({delivery_address:{address_line1:'Straße ausgeblendet',masked:true}}),true);
 assert.equal(orderModel.isMaskedAddress({delivery_address:{address_line1:'Teststraße 1'}}),false);
 assert.equal(orderModel.isMaskedAddress({delivery_address:null}),false);
});

test('a ticket printed here carries the stored values: paper is for the kitchen and the driver',async()=>{
 const log=[];
 const db={from:t=>{log.push(['from',t]);return builder(log,()=>({data:{customer_name:'Ayşe Kaya',delivery_address:{address_line1:'Teststraße 1'}},error:null}))}};
 const order={id:'o2',customer_name:'A***',delivery_address:{address_line1:'Straße ausgeblendet',masked:true},order_items:[]};
 const stored=await reads.withStoredCustomerFields(db,tenantId,order);
 assert.equal(stored.customer_name,'Ayşe Kaya');
 assert.deepEqual(stored.delivery_address,{address_line1:'Teststraße 1'});
 assert.deepEqual(log,[['from','orders'],['select','customer_name,customer_phone,delivery_address,notes'],['eq','tenant_id',tenantId],['eq','id','o2'],['maybeSingle']]);
 const failed=await reads.withStoredCustomerFields({from:()=>builder([],()=>({data:null,error:{code:'42501'}}))},tenantId,order);
 assert.equal(failed,order,'a refused read prints what the board has');
 assert.equal(await reads.withStoredCustomerFields({rpc(){}},tenantId,order),order);
});
