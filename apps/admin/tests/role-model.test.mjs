// Admin role model A in the UI: navigation per role, team request shapes and labels (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/roleModel.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const model=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const tenantId='22222222-2222-4222-8222-222222222222';

test('navigation follows role model A',()=>{
 for(const role of ['owner','admin'])for(const view of ['integrations','notifications','legal','settings','team','products'])assert.ok(model.viewsForRole(role).includes(view),`${role} ${view}`);
 assert.deepEqual(model.viewsForRole('staff'),['overview','orders','theke','kitchen','haccp','delivery','products','notifications'],'Service never punches from a personal account');
 assert.ok(model.viewsForRole('owner').includes('theke'));
 assert.ok(model.viewsForRole('admin').includes('theke'));
 assert.ok(model.viewsForRole('kitchen').includes('theke'));
 assert.ok(!model.viewsForRole('driver').includes('theke'));
 assert.deepEqual(model.viewsForRole('kitchen'),['overview','orders','theke','kitchen','haccp','timeClock']);
 assert.deepEqual(model.viewsForRole('driver'),['overview','delivery']);
 assert.deepEqual(model.viewsForRole('cashier'),['orders','theke','kitchen','timeClock']);
 assert.deepEqual(model.viewsForRole(null),['overview']);
 for(const role of ['cashier','kitchen','driver',null])assert.ok(!model.viewsForRole(role).includes('notifications'),`${role} notifications`);
 for(const view of ['overview','products','delivery','promotions','referrals','upselling','statistics','fraud'])assert.ok(!model.viewsForRole('cashier').includes(view),`cashier ${view}`);
 for(const role of ['staff','cashier','kitchen','driver',null])for(const view of ['documents','integrations','legal','settings','team'])assert.ok(!model.viewsForRole(role).includes(view),`${role} ${view}`);
});
test('the counter tablet opens on Bestellungen; every other role on the overview',()=>{
 assert.equal(model.startViewForRole('cashier'),'orders');
 for(const role of ['owner','admin','staff','kitchen','driver',null])assert.equal(model.startViewForRole(role),'overview',String(role));
});
test('only owner, admin, staff and cashier confirm payments',()=>{
 for(const role of ['owner','admin','staff','cashier'])assert.equal(model.canConfirmPayments(role),true,role);
 for(const role of ['kitchen','driver',null])assert.equal(model.canConfirmPayments(role),false,String(role));
});
test('order_receipt read matches RPC roles and order types',()=>{
 for(const role of ['owner','admin','staff','cashier']){
  assert.equal(model.canReadOrderReceipt(role,'pickup'),true,`${role} pickup`);
  assert.equal(model.canReadOrderReceipt(role,'delivery'),true,`${role} delivery`);
 }
 assert.equal(model.canReadOrderReceipt('kitchen','pickup'),true);
 assert.equal(model.canReadOrderReceipt('kitchen','delivery'),false);
 assert.equal(model.canReadOrderReceipt('driver','delivery'),true);
 assert.equal(model.canReadOrderReceipt('driver','pickup'),false);
 assert.equal(model.canReadOrderReceipt(null,'pickup'),false);
});
test('the new-order alarm reaches every role that accepts orders; "Gesehen" every role on the delivery board',()=>{
 for(const role of ['owner','admin','staff','cashier','kitchen'])assert.equal(model.canAcceptOrders(role),true,role);
 for(const role of ['driver',null])assert.equal(model.canAcceptOrders(role),false,String(role));
 for(const role of ['owner','admin','staff','cashier','kitchen','driver']){
  assert.equal(model.canAcceptOrders(role),model.viewsForRole(role).includes('orders'),`${role} accepts where it sees orders`);
  assert.equal(model.canMarkDeliverySeen(role),model.viewsForRole(role).includes('delivery'),`${role} marks seen where it sees deliveries`);
 }
 assert.equal(model.canMarkDeliverySeen(null),false);
});
test('only owners hand out or change the owner role',()=>{
 assert.deepEqual(model.assignableRoles('owner'),['owner','admin','staff','cashier','kitchen','driver','seller'],'the seller only from an owner (docs/VORFUEHRMODUS.md)');
 assert.deepEqual(model.assignableRoles('admin'),['admin','staff','cashier','kitchen','driver']);
 for(const role of ['staff','cashier','kitchen','driver',null])assert.deepEqual(model.assignableRoles(role),[]);
 const owner={userId:'u1',email:'o@x',role:'owner',createdAt:'',isSelf:false},cook={...owner,role:'kitchen'};
 assert.equal(model.canChangeMember('admin',owner),false);assert.equal(model.canChangeMember('owner',owner),true);
 assert.equal(model.canChangeMember('admin',cook),true);assert.equal(model.canChangeMember('staff',cook),false);
});
test('team calls use the audited RPCs with the admin_ui channel',async()=>{
 const calls=[];const db={rpc:async(name,args)=>{calls.push([name,args]);return {data:[],error:null};}};
 await model.listTeam(db,tenantId);
 await model.setTeamMemberRole(db,tenantId,'u1','staff');
 await model.removeTeamMember(db,tenantId,'u1');
 assert.deepEqual(calls,[
  ['list_tenant_members_v1',{p_tenant_id:tenantId}],
  ['set_tenant_member_role_v1',{p_tenant_id:tenantId,p_user_id:'u1',p_role:'staff',p_source:'admin_ui'}],
  ['remove_tenant_member_v1',{p_tenant_id:tenantId,p_user_id:'u1',p_source:'admin_ui'}],
 ]);
});
test('database refusals become German messages without raw error text',async()=>{
 const fail=error=>({rpc:async()=>({data:null,error})});
 assert.match((await model.removeTeamMember(fail({code:'P0002',message:'Not a member'}),tenantId,'u')).error,/nicht mehr zum Team/);
 assert.match((await model.setTeamMemberRole(fail({code:'23514',message:'keep owner'}),tenantId,'u','staff')).error,/mindestens einen Inhaber/);
 assert.match((await model.setTeamMemberRole(fail({code:'42501',message:'Only owners may grant or change the owner role'}),tenantId,'u','owner')).error,/Nur Inhaber/);
 const other=(await model.removeTeamMember(fail({code:'XX000',message:'internal detail'}),tenantId,'u')).error;
 assert.ok(!other.includes('internal detail'));
});
test('audit lines name the change, the acting role and the channel',()=>{
 const base={id:'1',created_at:'2026-10-10T10:00:00Z',actor_role:'owner',source:'ai'};
 assert.equal(model.describeAuditEvent({...base,action:'member.role_changed',target:'u',previous:{role:'staff',email:'a@x'},next:{role:'kitchen',email:'a@x'}}),'a@x: Service → Küche (Inhaber via KI)');
 assert.equal(model.describeAuditEvent({...base,action:'member.role_changed',target:'u',previous:{role:'staff',email:'a@x'},next:{role:'cashier',email:'a@x'}}),'a@x: Service → Kasse (Inhaber via KI)');
 assert.equal(model.describeAuditEvent({...base,source:'admin_ui',action:'integration.account_bound',target:'paypal',previous:{external_account_id:'M1',status:'connected'},next:{external_account_id:'M2',status:'connected'}}),'PayPal: Auszahlungskonto M1 → M2 (Inhaber via Admin)');
 assert.equal(model.describeAuditEvent({...base,source:'api',action:'alert_settings.updated',target:'ops_alerts',previous:{alert_email:null},next:{alert_email:'alarm@x'}}),'Alarm-E-Mail: — → alarm@x (Inhaber via API)');
 assert.equal(model.describeAuditEvent({...base,source:'admin_ui',action:'product.availability_changed',target:'p',previous:{name:'Toast',is_available:true,is_sold_out:false},next:{is_available:false,is_sold_out:false,batch:14}}),
  'Produkt „Toast“: Im Shop → Nicht im Shop, Sammelaktion für 14 Produkte (Inhaber via Admin)');
 assert.equal(model.describeAuditEvent({...base,action:'product.availability_changed',target:'p',previous:{name:'Cola',is_available:true,is_sold_out:false},next:{is_available:true,is_sold_out:true}}),
  'Produkt „Cola“: Im Shop → Ausverkauft (Inhaber via KI)');
 assert.equal(model.describeAuditEvent({...base,actor_role:null,source:'sync',action:'product.deleted',target:'p',previous:{name:'Toast Deluxe',is_available:true,is_sold_out:false},next:{deleted:true}}),
  'Produkt „Toast Deluxe“ gelöscht (Unbekannt via Abgleich)');
 assert.equal(model.describeAuditEvent({...base,source:'admin_ui',action:'category.updated',target:'c',previous:{name:'Getraenke',is_active:true},next:{name:'Getränke',is_active:true}}),
  'Kategorie „Getraenke“ umbenannt in „Getränke“ (Inhaber via Admin)');
 assert.equal(model.describeAuditEvent({...base,actor_role:'admin',source:'admin_ui',action:'category.updated',target:'c',previous:{name:'Saucen',sort_order:2},next:{name:'Saucen',sort_order:5}}),
  'Kategorie „Saucen“ geändert (Admin via Admin)');
});
test('invitations: owners handle every invitation, admins all but owner invitations, others none',()=>{
 for(const r of ['owner','admin','staff','cashier','kitchen','driver'])assert.equal(model.canManageInvitation('owner',{role:r}),true,r);
 assert.equal(model.canManageInvitation('admin',{role:'owner'}),false);assert.equal(model.canManageInvitation('admin',{role:'driver'}),true);
 for(const actor of ['staff','cashier','kitchen','driver',null])assert.equal(model.canManageInvitation(actor,{role:'driver'}),false,String(actor));
});
test('invitations: list, revoke and signed-in acceptance use the member RPCs with the admin_ui channel',async()=>{
 const calls=[];const db={rpc:async(name,args)=>{calls.push([name,args]);return {data:name==='accept_tenant_invitation_v1'?{tenantId}:[],error:null};}};
 await model.listInvitations(db,tenantId);
 await model.revokeInvitation(db,tenantId,'i1');
 assert.deepEqual(await model.acceptInvitationSignedIn(db,'a'.repeat(64)),{tenantId,code:null,error:null});
 assert.deepEqual(calls,[
  ['list_tenant_invitations_v1',{p_tenant_id:tenantId}],
  ['revoke_tenant_invitation_v1',{p_tenant_id:tenantId,p_invitation_id:'i1',p_source:'admin_ui'}],
  ['accept_tenant_invitation_v1',{p_token:'a'.repeat(64),p_source:'admin_ui'}],
 ]);
 const fail=error=>({rpc:async()=>({data:null,error})});
 const mismatch=await model.acceptInvitationSignedIn(fail({code:'42501',message:'x',hint:'email_mismatch'}),'a'.repeat(64));
 assert.equal(mismatch.code,'email_mismatch');assert.match(mismatch.error,/andere E-Mail-Adresse/);
 assert.match((await model.revokeInvitation(fail({code:'42501',message:'x',hint:'owner_role'}),tenantId,'i1')).error,/Nur Inhaber/);
 assert.ok(!(await model.revokeInvitation(fail({code:'XX000',message:'internal detail'}),tenantId,'i1')).error.includes('internal detail'));
});
test('invitations: create, resend and the new-account acceptance go to the admin Worker',async()=>{
 const calls=[];const original=globalThis.fetch;
 globalThis.fetch=async(path,init)=>{calls.push([path,JSON.parse(init.body),init.headers.authorization??null]);
  return new Response(JSON.stringify(path.endsWith('/accept')?{tenantId}:{invitation:{id:'i1',email:'a@x'}}),{status:200});};
 try{
  assert.equal((await model.inviteTeamMember('jwt',tenantId,'a@x','kitchen')).sent,true);
  await model.resendInvitation('jwt',tenantId,'i1');
  assert.equal((await model.acceptInvitationWithPassword('b'.repeat(64),'lange-geheim')).tenantId,tenantId);
 }finally{globalThis.fetch=original;}
 assert.deepEqual(calls,[
  ['/api/team/invitations',{tenantId,email:'a@x',role:'kitchen',source:'admin_ui'},'Bearer jwt'],
  ['/api/team/invitations/resend',{tenantId,invitationId:'i1',source:'admin_ui'},'Bearer jwt'],
  ['/api/invitations/accept',{token:'b'.repeat(64),password:'lange-geheim',source:'admin_ui'},null],
 ]);
});
test('invitations: the link token is read from the fragment only when well-formed',()=>{
 const t='c'.repeat(64);
 assert.equal(model.inviteTokenFromHash(`#invite=${t}`),t);
 for(const hash of ['','#invite=abc',`#invite=${t.toUpperCase()}`,`#other=${t}`])assert.equal(model.inviteTokenFromHash(hash),null,hash);
});
test('invitation audit lines',()=>{
 const base={id:'1',created_at:'2026-10-10T10:00:00Z',actor_role:'admin',source:'admin_ui',target:'i1'};
 assert.equal(model.describeAuditEvent({...base,action:'invitation.created',previous:null,next:{email:'a@x',role:'kitchen'}}),'a@x als Küche eingeladen (Admin via Admin)');
 assert.equal(model.describeAuditEvent({...base,action:'invitation.created',previous:{email:'a@x',role:'kitchen'},next:{email:'a@x',role:'driver'}}),'Einladung an a@x erneuert: Küche → Fahrer (Admin via Admin)');
 assert.equal(model.describeAuditEvent({...base,source:'ai',action:'invitation.resent',previous:{email:'a@x',role:'kitchen'},next:{email:'a@x',role:'kitchen'}}),'Einladung an a@x erneut gesendet (Admin via KI)');
 assert.equal(model.describeAuditEvent({...base,action:'invitation.revoked',previous:{email:'a@x',role:'kitchen'},next:null}),'Einladung an a@x widerrufen (Admin via Admin)');
 assert.equal(model.describeAuditEvent({...base,actor_role:'kitchen',action:'invitation.accepted',previous:null,next:{email:'a@x',role:'kitchen'}}),'a@x hat die Einladung angenommen (Küche via Admin)');
 assert.equal(model.describeAuditEvent({...base,actor_role:'kitchen',action:'member.added',previous:null,next:{email:'a@x',role:'kitchen'}}),'a@x als Küche aufgenommen (Küche via Admin)');
});
