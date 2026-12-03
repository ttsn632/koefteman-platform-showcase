// D3 admin control for the order-acceptance pause: request shape, role gate and labels (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/orderAcceptanceModel.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const model=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const tenantId='22222222-2222-4222-8222-222222222222';

test('role gate matches the server role check',()=>{
 for(const role of ['owner','admin','staff'])assert.equal(model.canManageOrderAcceptance(role),true,role);
 for(const role of ['kitchen','driver',null,undefined,''])assert.equal(model.canManageOrderAcceptance(role),false,String(role));
});
test('requests carry tenant, mode, admin_ui source and only send an end time for paused',()=>{
 const until=new Date('2026-10-09T15:30:00Z');
 assert.deepEqual(model.pauseRequest(tenantId,'paused',until,'  Küche voll  '),
  {p_tenant_id:tenantId,p_mode:'paused',p_paused_until:'2026-10-09T15:30:00.000Z',p_note:'Küche voll',p_source:'admin_ui'});
 assert.deepEqual(model.pauseRequest(tenantId,'closed_today',until,''),
  {p_tenant_id:tenantId,p_mode:'closed_today',p_paused_until:null,p_note:null,p_source:'admin_ui'});
 assert.equal(model.pauseRequest(tenantId,'open',until,'x').p_paused_until,null);
});
test('pause until a wall-clock time uses the tenant timezone and rolls to tomorrow',()=>{
 const now=new Date('2026-10-09T12:00:00Z'); // 14:00 Berlin, 08:00 New York
 assert.equal(model.nextLocalTime('18:30','Europe/Berlin',now).toISOString(),'2026-10-09T16:30:00.000Z');
 assert.equal(model.nextLocalTime('18:30','America/New_York',now).toISOString(),'2026-10-09T22:30:00.000Z');
 assert.equal(model.nextLocalTime('13:00','Europe/Berlin',now).toISOString(),'2026-10-10T11:00:00.000Z');
 // Across the Berlin DST end (Sunday 2026-10-25): 11:00 local is 10:00 UTC.
 assert.equal(model.nextLocalTime('11:00','Europe/Berlin',new Date('2026-10-24T20:00:00Z')).toISOString(),'2026-10-25T10:00:00.000Z');
 assert.equal(model.nextLocalTime('','Europe/Berlin',now),null);
 assert.equal(model.nextLocalTime('7:5','Europe/Berlin',now),null);
});
test('status and audit labels',()=>{
 const base={accepting_orders:false,paused_until:null,next_opening_at:null,timezone:'Europe/Berlin'};
 assert.equal(model.describeOrderAcceptance({...base,accepting_orders:true,state:'open'}),'Bestellungen werden angenommen. Es gelten die Öffnungszeiten.');
 assert.equal(model.describeOrderAcceptance({...base,state:'paused',paused_until:'2026-10-09T15:30:00Z',next_opening_at:'2026-10-09T15:30:00Z'}),
  'Bestellannahme pausiert bis Fr., 09.10., 17:30 Uhr.');
 assert.equal(model.describeOrderAcceptance({...base,state:'paused',paused_until:'2026-10-09T20:30:00Z',next_opening_at:'2026-10-10T09:00:00Z'}),
  'Bestellannahme pausiert bis Fr., 09.10., 22:30 Uhr. Wieder offen ab Sa., 10.10., 11:00 Uhr.');
 assert.equal(model.describeOrderAcceptance({...base,state:'closed_today',next_opening_at:'2026-10-10T09:00:00Z'}),
  'Heute geschlossen: keine neuen Bestellungen. Wieder offen ab Sa., 10.10., 11:00 Uhr.');
 assert.equal(model.describeEvent({id:'e',created_at:'2026-10-09T12:00:00Z',actor_role:'staff',source:'ai',previous_mode:'open',mode:'paused',paused_until:'2026-10-09T12:30:00Z',note:null},'Europe/Berlin'),
  'Fr., 09.10., 14:00 · Pausiert bis Fr., 09.10., 14:30 Uhr · KI (staff)');
});
test('changes are written through the audited RPC and surface the server result',async()=>{
 const calls=[];
 const saved={accepting_orders:false,state:'closed_today',paused_until:null,next_opening_at:null,timezone:'Europe/Berlin'};
 const ok={rpc:async(name,args)=>{calls.push({name,args});return {data:saved,error:null}}};
 assert.deepEqual(await model.setOrderAcceptance(ok,tenantId,'closed_today',null,' Personal krank '),{status:saved,error:null});
 assert.deepEqual(calls,[{name:'set_order_acceptance_v1',args:{p_tenant_id:tenantId,p_mode:'closed_today',p_paused_until:null,p_note:'Personal krank',p_source:'admin_ui'}}]);
 const refused={rpc:async()=>({data:null,error:{message:'Not allowed to change order acceptance'}})};
 assert.deepEqual(await model.setOrderAcceptance(refused,tenantId,'open',null,''),{status:null,error:'Not allowed to change order acceptance'});
});
