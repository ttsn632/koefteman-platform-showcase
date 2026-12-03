// Personalbogen in the admin Worker (src/staffCrypto.ts, src/staffModel.ts, src/staffApi.ts, docs/PERSONALBOGEN.md), PR 2
// of the plan of 05.11.2026: the AES-GCM envelope (round trip, bound to restaurant, record and section, key id for the
// rotation), the checks of Steuer-ID, SV-Nummer and IBAN, the missing fields, the CSV, and the /api/staff/* routes against
// a mocked PostgREST that answers the RPCs of migration 202611051001 from memory. Source 'ai' gets 403 before any
// request; no value reaches a log line or the list. Synthetic data and a random test key; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {loadModule} from './load-module.mjs';

const staffCrypto=await loadModule('../src/staffCrypto.ts');
const model=await loadModule('../src/staffModel.ts');
const {STAFF_PATHS}=await loadModule('../src/staffApi.ts');
const contractModel=await loadModule('../src/staffContract.ts');
const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',OTHER_TENANT='bbbbbbbb-0000-4000-8000-00000000000b';
const OWNER='11111111-0000-4000-8000-000000000001',EMPLOYEE='22222222-0000-4000-8000-000000000002';
const RECORD='33333333-0000-4000-8000-000000000003',RECORD2='44444444-0000-4000-8000-000000000004',INVITATION='55555555-0000-4000-8000-000000000005';
const randomKey=()=>Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64');
const KEY=randomKey(),OLD_KEY=randomKey();
const STAFF_DATA_KEY=`k2:${KEY}`;
const ENVELOPE_DB=/^v1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/; // staff_record_envelope_ok
const FIELD_NAME_DB=/^[a-z][A-Za-z0-9_.]{0,63}$/; // staff_record_field_names_ok

// Synthetic but valid values (checksums pass).
const TAX_ID='86095742719',SV='15070649C103',IBAN='DE89370400440532013000';
const employeeInput={birthDate:'1990-04-12',birthPlace:'Izmir',birthCountry:'TR',sex:'m',nationality:'TR',street:'Musterweg 1',postalCode:'10115',city:'Berlin',
 phone:'+49 170 1234567',taxId:'860 957 427 19',taxClass:'1',mainEmployer:true,churchTax:'keine',svNumber:'15 070649 C 103',healthInsurer:'AOK Nordost',
 healthInsuranceType:'gesetzlich',childrenCount:1,childrenBirthDates:['2018-02-01'],otherEmployment:'keine',iban:'DE89 3704 0044 0532 0130 00',accountHolder:'Ali Muster',
 residenceType:'Aufenthaltserlaubnis § 18a',residenceValidUntil:'2028-12-31',workPermitted:true,schoolEducation:'3',vocationalEducation:'2',ifsgCertificateDate:'2026-10-20'};
const SECRET_VALUES=[TAX_ID,SV,IBAN,'Izmir','Musterweg 1','1234567','AOK Nordost','Aufenthaltserlaubnis','14.50','14,5'];

const ring=()=>staffCrypto.staffKeyring(STAFF_DATA_KEY);
const ctx=(over={})=>({tenantId:TENANT,recordId:RECORD,section:'employee',...over});
const rejectsWith=(promise,code)=>assert.rejects(promise,e=>e instanceof staffCrypto.StaffCryptoError&&e.code===code&&!e.message.includes(KEY));

// ---------------------------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------------------------
test('envelope round trip: the shape the database checks, a new IV per write, the value comes back',async()=>{
 const r=await ring();
 const a=await staffCrypto.encryptEnvelope(r,ctx(),{taxId:TAX_ID,birthPlace:'Izmir'});
 const b=await staffCrypto.encryptEnvelope(r,ctx(),{taxId:TAX_ID,birthPlace:'Izmir'});
 assert.match(a,ENVELOPE_DB);assert.ok(a.startsWith('v1.k2.'));assert.notEqual(a,b);
 assert.ok(!a.includes(TAX_ID)&&!a.includes('Izmir'));
 assert.deepEqual(await staffCrypto.decryptEnvelope(r,ctx(),a),{taxId:TAX_ID,birthPlace:'Izmir'});
 assert.match(await staffCrypto.encryptEnvelope(r,ctx(),{}),ENVELOPE_DB);
});

test('wrong AAD fails: another record, another section, another restaurant; a changed ciphertext fails too',async()=>{
 const r=await ring();
 const sealed=await staffCrypto.encryptEnvelope(r,ctx(),{iban:IBAN});
 await rejectsWith(staffCrypto.decryptEnvelope(r,ctx({recordId:RECORD2}),sealed),'decrypt_failed');
 await rejectsWith(staffCrypto.decryptEnvelope(r,ctx({section:'employee_sensitive'}),sealed),'decrypt_failed');
 await rejectsWith(staffCrypto.decryptEnvelope(r,ctx({tenantId:OTHER_TENANT}),sealed),'decrypt_failed');
 const flipped=sealed.slice(0,-3)+(sealed.at(-3)==='A'?'B':'A')+sealed.slice(-2);
 await rejectsWith(staffCrypto.decryptEnvelope(r,ctx(),flipped),'decrypt_failed');
 await rejectsWith(staffCrypto.decryptEnvelope(r,ctx(),'v1.k2.short'),'envelope_invalid');
 await rejectsWith(staffCrypto.decryptEnvelope(r,ctx(),'{"taxId":"86095742719"}'),'envelope_invalid');
});

test('key id: another key under the same id fails, an unknown id is reported as such, a rotation reads old and writes new',async()=>{
 const old=await staffCrypto.staffKeyring(`k1:${OLD_KEY}`);
 const sealedOld=await staffCrypto.encryptEnvelope(old,ctx(),{taxId:TAX_ID});
 await rejectsWith(staffCrypto.decryptEnvelope(await staffCrypto.staffKeyring(`k1:${KEY}`),ctx(),sealedOld),'decrypt_failed');
 await rejectsWith(staffCrypto.decryptEnvelope(await ring(),ctx(),sealedOld),'unknown_key');
 const rotated=await staffCrypto.staffKeyring(`k2:${KEY},k1:${OLD_KEY}`);
 assert.deepEqual(await staffCrypto.decryptEnvelope(rotated,ctx(),sealedOld),{taxId:TAX_ID});
 const fresh=await staffCrypto.encryptEnvelope(rotated,ctx(),{taxId:TAX_ID});
 assert.equal(staffCrypto.envelopeKeyId(fresh),'k2');assert.equal(staffCrypto.envelopeKeyId(sealedOld),'k1');
});

test('STAFF_DATA_KEY: missing or malformed is refused with a code, never with the value',async()=>{
 await rejectsWith(staffCrypto.staffKeyring(undefined),'key_missing');
 await rejectsWith(staffCrypto.staffKeyring('  '),'key_missing');
 for(const bad of [KEY,`k1:${KEY.slice(0,20)}`,`k 1:${KEY}`,`k1:${KEY},k1:${OLD_KEY}`,`:${KEY}`,'k1:not base64!'])await rejectsWith(staffCrypto.staffKeyring(bad),'key_invalid');
});

// ---------------------------------------------------------------------------------------------
// Validation, missing fields, masking, CSV
// ---------------------------------------------------------------------------------------------
test('Steuer-ID: 11 digits, digit rule and MOD 11,10 check digit',()=>{
 for(const ok of [TAX_ID,'47036892816','65929970489','57549285017','25768131411'])assert.equal(model.validTaxId(ok),true,ok);
 for(const bad of ['86095742718','02476291358','12345678903','1234567890','8609574271a','11111111111'])assert.equal(model.validTaxId(bad),false,bad);
 const field=model.FIELD_BY_NAME.get('taxId');
 assert.deepEqual(model.checkValue(field,'860 957 427 19'),{value:TAX_ID});
 assert.deepEqual(model.checkValue(field,'86095742718'),{error:'invalid_tax_id'});
});

test('SV-Nummer: 8 digits, letter, 3 digits, check digit',()=>{
 for(const ok of [SV,'65170839J003'])assert.equal(model.validSvNumber(ok),true,ok);
 for(const bad of ['15070649C104','15070649C10','1507064XC103','150706491103'])assert.equal(model.validSvNumber(bad),false,bad);
 assert.deepEqual(model.checkValue(model.FIELD_BY_NAME.get('svNumber'),'15 070649 c 103'),{value:SV});
});

test('IBAN: modulo 97, German length 22',()=>{
 assert.equal(model.validIban(IBAN),true);
 assert.equal(model.validIban('GB82WEST12345698765432'),true);
 for(const bad of ['DE89370400440532013001','DE8937040044053201300','DE89 3704','XX00'])assert.equal(model.validIban(bad),false,bad);
 assert.deepEqual(model.checkValue(model.FIELD_BY_NAME.get('iban'),'de89 3704 0044 0532 0130 00'),{value:IBAN});
});

test('field checks: unknown and foreign fields, dates, options, numbers; church tax only as the optional code; no health field',()=>{
 const r=model.checkFields({taxId:TAX_ID,payAmount:14.5,nope:1},model.EMPLOYEE_WRITABLE,'2026-11-05');
 assert.deepEqual(r,{errors:{payAmount:'not_allowed',nope:'unknown_field'}});
 assert.deepEqual(model.checkFields({birthDate:'2027-01-01'},model.EMPLOYEE_WRITABLE,'2026-11-05'),{errors:{birthDate:'future_date'}});
 assert.deepEqual(model.checkFields({birthDate:'2026-02-30'},model.EMPLOYEE_WRITABLE,'2026-11-05'),{errors:{birthDate:'invalid_date'}});
 assert.deepEqual(model.checkFields({churchTax:'katholisch'},model.EMPLOYEE_WRITABLE),{errors:{churchTax:'invalid_option'}});
 assert.deepEqual(model.checkFields({street:'a\nb'},model.EMPLOYEE_WRITABLE),{errors:{street:'invalid_text'}});
 assert.deepEqual(model.checkFields({payAmount:'14,50',weeklyHours:'20'},model.EMPLOYER_WRITABLE),{values:{payAmount:14.5,weeklyHours:20}});
 assert.deepEqual(model.checkFields({firstName:''},model.EMPLOYEE_WRITABLE),{errors:{firstName:'required'}});
 assert.equal(model.FIELD_BY_NAME.get('churchTax').required,false);
 assert.equal(model.FIELD_BY_NAME.get('churchTax').store,'employee_sensitive');
 assert.ok(!model.ALL_FIELD_NAMES.some(n=>/religion|konfession|behinder|health(?!Insur)|krank(?!enkasse)/i.test(n)));
 for(const n of [...model.CSV_FIELD_NAMES,...model.ALL_FIELD_NAMES])assert.match(n,FIELD_NAME_DB);
});

test('missing fields: residence block only outside EU/EEA/CH, children dates per child, optional fields never missing',()=>{
 const all=model.missingFields({});
 assert.ok(all.includes('taxId')&&all.includes('payAmount')&&!all.includes('residenceType')&&!all.includes('churchTax')&&!all.includes('birthName'));
 const filled=Object.fromEntries(Object.entries(model.checkFields(employeeInput,model.EMPLOYEE_WRITABLE,'2026-11-05').values));
 const m=model.missingFields({...filled,firstName:'Ali',lastName:'Muster'});
 assert.deepEqual(m.filter(n=>model.EMPLOYEE_WRITABLE.has(n)),[]);
 assert.ok(m.includes('residenceCopyOnFile'),'non-EU: the owner has to note the copy');
 assert.ok(!model.missingFields({...filled,nationality:'DE'}).includes('residenceType'));
 assert.ok(model.missingFields({...filled,nationality:'US',residenceType:null}).includes('residenceType'));
 assert.ok(model.missingFields({...filled,childrenCount:2}).includes('childrenBirthDates'));
 assert.ok(!model.missingFields({...filled,childrenCount:0,childrenBirthDates:null}).includes('childrenBirthDates'));
 assert.deepEqual(model.missingFields({},['employment'],['payAmount','taxId']).filter(n=>model.FIELD_BY_NAME.get(n).store==='employment'),['payAmount']);
});

test('masking: the employee sees Steuer-ID, SV-Nummer and IBAN only with the last 4 characters',()=>{
 const v=model.employeeView({taxId:TAX_ID,svNumber:SV,iban:IBAN,city:'Berlin',payAmount:14.5});
 assert.equal(v.taxId,'•••••••2719');assert.equal(v.svNumber,'••••••••C103');assert.equal(v.iban,`${'•'.repeat(18)}3000`);
 assert.ok(!v.iban.includes('3704'));assert.equal(v.city,'Berlin');assert.ok(!('payAmount' in v),'the owner part is not shown');
});

test('CSV: BOM, ";", CRLF, German dates and labels, quoting and no formula cells',()=>{
 const csv=model.staffCsv([{values:{lastName:'Muster; "A"',firstName:'=HYPERLINK("x")',birthDate:'1990-04-12',mainEmployer:true,taxClass:'1',payAmount:14.5,phone:'+49 170 1'},
  status:'submitted',exitDate:null,email:'ali@example.test',missing:['iban']}]);
 assert.ok(csv.startsWith('﻿Nachname;Vorname;'));assert.ok(csv.endsWith('\r\n'));
 const row=csv.split('\r\n')[1];
 assert.ok(row.startsWith(`"Muster; ""A""";"'=HYPERLINK(""x"")";`),row);
 assert.match(row,/;12\.04\.1990;/);assert.match(row,/;ja;/);assert.match(row,/;I;/);assert.match(row,/;14,5;/);assert.match(row,/;'\+49 170 1;/);
 assert.match(row,/;abgegeben;;ali@example\.test;IBAN$/);
});

// ---------------------------------------------------------------------------------------------
// Routes, against an in-memory database that answers the RPCs like migrations 202611051001 and 202611053001
// ---------------------------------------------------------------------------------------------
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 RESEND_API_KEY:'re_test_placeholder',INVITATION_FROM:'Test <team@example.test>',ASSETS:{fetch:()=>new Response('asset')}};
const env={...base,STAFF_DATA_KEY};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const refuse=(hint,code='P0001',status=400)=>ok({code,hint,message:'refused'},status);

function database(){
 const records=new Map(),events=[];
 const employer={name:'Testimbiss',ownerName:null,addressLine1:'Beispielweg 2',addressLine2:null,postalCode:'12345',city:'Musterstadt'};
 const plain=r=>{const {employeeCt,employeeSensitiveCt,employmentCt,tenantId,...rest}=r;return {...rest,linked:!!r.userId,status:r.exitDate&&r.exitDate<='2026-11-05'?'exited':r.status}};
 const full=r=>({...plain(r),employeeCt:r.employeeCt,employeeSensitiveCt:r.employeeSensitiveCt,employmentCt:r.employmentCt});
 const log=(a,action,id,fields)=>events.push({action,record:id,actor:a.p_actor_user_id,fields:fields??[]});
 const add=(over={})=>{const r={id:RECORD,tenantId:TENANT,firstName:'Ali',lastName:'Muster',status:'in_progress',userId:EMPLOYEE,email:'ali@example.test',invitationId:null,
  startDate:'2026-11-15',exitDate:null,weeklyHours:20,ifsgCertificateDate:null,ifsgBriefingDate:null,residenceCopyOnFile:false,missingFields:[],employeeCt:null,
  employeeSensitiveCt:null,employmentCt:null,...over};records.set(r.id,r);return r};
 const mine=a=>[...records.values()].find(r=>r.tenantId===a.p_tenant_id&&r.userId===a.p_actor_user_id);
 const one=a=>{const r=records.get(a.p_record_id);return r&&r.tenantId===a.p_tenant_id?r:null};
 const handlers={
  list_staff_records_v1:a=>{log(a,'list_viewed',null);return [...records.values()].filter(r=>r.tenantId===a.p_tenant_id).map(full)},
  staff_record_for_manager_v1:a=>{const r=one(a);if(!r)return refuse('record_not_found','P0002');log(a,'viewed',r.id,a.p_fields);return full(r)},
  staff_record_status_for_self_v1:a=>{const r=mine(a);return r?{linked:true,status:plain(r).status}:{linked:false}},
  staff_record_for_self_v1:a=>{const r=mine(a);if(!r)return {linked:false};log(a,'viewed',r.id,a.p_fields);const {employmentCt,...rest}=full(r);return rest},
  save_staff_record_self_v1:a=>{const r=mine(a);if(!r)return refuse('record_not_found','P0002');
   for(const e of [a.p_employee_ct,a.p_employee_sensitive_ct])if(e!==null&&!ENVELOPE_DB.test(e))return refuse('invalid_envelope','22023');
   for(const n of [...a.p_missing_fields,...a.p_fields])if(!FIELD_NAME_DB.test(n))return refuse('invalid_field_names','22023');
   Object.assign(r,{firstName:a.p_first_name,lastName:a.p_last_name,employeeCt:a.p_employee_ct??r.employeeCt,employeeSensitiveCt:a.p_employee_sensitive_ct??r.employeeSensitiveCt,
    ifsgCertificateDate:a.p_ifsg_certificate_date,missingFields:a.p_missing_fields,status:a.p_submit||['submitted','checked'].includes(r.status)?'submitted':'in_progress'});
   log(a,'edited',r.id,a.p_fields);if(a.p_submit)log(a,'submitted',r.id);return plain(r)},
  save_staff_record_employment_v1:a=>{const r=one(a);if(!r)return refuse('record_not_found','P0002');
   if(a.p_employment_ct!==null&&!ENVELOPE_DB.test(a.p_employment_ct))return refuse('invalid_envelope','22023');
   for(const n of [...a.p_missing_fields,...a.p_fields])if(!FIELD_NAME_DB.test(n))return refuse('invalid_field_names','22023');
   Object.assign(r,{firstName:a.p_first_name,lastName:a.p_last_name,startDate:a.p_start_date,weeklyHours:a.p_weekly_hours,ifsgBriefingDate:a.p_ifsg_briefing_date,
    residenceCopyOnFile:a.p_residence_copy_on_file,employmentCt:a.p_employment_ct??r.employmentCt,missingFields:a.p_missing_fields});
   log(a,'edited',r.id,a.p_fields);return plain(r)},
  create_staff_record_v1:a=>{const r=add({id:RECORD2,firstName:a.p_first_name,lastName:a.p_last_name,invitationId:a.p_invitation_id,userId:a.p_user_id,
   status:'invited',email:null,startDate:a.p_start_date,weeklyHours:a.p_weekly_hours});log(a,'created',r.id,['first_name','last_name']);return plain(r)},
  export_staff_records_v1:a=>{const rows=a.p_record_ids.map(id=>records.get(id));if(rows.some(r=>!r||r.tenantId!==a.p_tenant_id))return refuse('record_not_found','P0002');
   rows.forEach(r=>log(a,'exported',r.id,a.p_fields));return rows.map(full)},
  set_staff_record_status_v1:a=>{const r=one(a);if(a.p_status==='checked'&&r.status!=='submitted')return refuse('invalid_status_change','55000');r.status=a.p_status;log(a,'checked',r.id,['status']);return plain(r)},
  staff_record_exit_v1:a=>{const r=one(a);r.exitDate=a.p_exit_date;log(a,'exited',r.id,['exit_date']);return plain(r)},
  delete_staff_record_v1:a=>refuse('owner_only','42501',403),
  staff_record_events_v1:a=>events.filter(e=>e.record===a.p_record_id),
  staff_employer_v1:a=>a.p_tenant_id===TENANT?{...employer}:refuse('forbidden','42501',403),
  save_staff_employer_v1:a=>{employer.ownerName=a.p_owner_name;return {...employer}},
  create_tenant_invitation_v1:a=>({id:INVITATION,email:a.p_email,role:a.p_role,createdAt:'2026-11-05T10:00:00Z',sentAt:'2026-11-05T10:00:00Z',sendCount:1,
   expiresAt:'2026-11-12T10:00:00Z',expired:false,invitedBy:OWNER,token:'f'.repeat(64),tenantId:TENANT,tenantName:'Köfteman',timezone:'Europe/Berlin',sender:null}),
 };
 return {records,events,employer,add,handlers};
}

async function call(path,body,{role='owner',user=OWNER,db=database(),environment=env}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));const args=init.body?JSON.parse(init.body):null;
  calls.push({path:url.pathname,host:url.host,args,auth:init.headers?.authorization});
  if(url.host==='api.resend.com')return ok({id:'mail_1'});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:user,role,tenantActive:true});
  if(url.pathname==='/rest/v1/tenant_invitations')return ok([{locale:'de'}]);
  const name=url.pathname.replace('/rest/v1/rpc/','');
  if(db.handlers[name]){const out=db.handlers[name](args);return out instanceof Response?out:ok(out)}
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),environment);
  const text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(await res.arrayBuffer());
  let parsed=null;try{parsed=JSON.parse(text)}catch{parsed=null}
  return {status:res.status,headers:res.headers,text,body:parsed,calls,logs,db,rpc:n=>calls.filter(c=>c.path===`/rest/v1/rpc/${n}`).map(c=>c.args)};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const line=r=>JSON.parse(r.logs.find(l=>l.includes('api_request')));
const noSecrets=(text,what)=>{for(const v of [...SECRET_VALUES,KEY,OLD_KEY])assert.ok(!text.includes(v),`${what} contains ${v}`)};

// A record the employee filled in through the Worker, plus the owner's part.
async function filled(){
 const db=database();db.add();
 const self=await call('/api/staff/save-self',{fields:employeeInput,submit:true},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(self.status,200,self.text);
 const emp=await call('/api/staff/save-employment',{recordId:RECORD,fields:{jobTitle:'Küchenhilfe',employmentType:'teilzeit',workDaysPerWeek:4,workplace:'Berlin',payType:'stunde',payAmount:'14,50',vacationDays:24}},{db});
 assert.equal(emp.status,200,emp.text);
 return db;
}

test('source ai: 403 on every /api/staff route before any request (no token check, no database)',async()=>{
 assert.equal(STAFF_PATHS.length,16);
 for(const path of STAFF_PATHS){
  for(const role of ['owner','cashier']){
   const r=await call(path,{source:'ai',recordId:RECORD,recordIds:[RECORD],fields:{taxId:TAX_ID}},{role});
   assert.equal(r.status,403,path);assert.equal(r.body.code,'ai_refused');assert.match(r.body.error,/Usta/);
   assert.deepEqual(r.calls,[],`${path} made a request`);
   assert.deepEqual([line(r).route,line(r).errorClass,line(r).reason],[path,'forbidden','ai_refused']);
  }
 }
});

test('roles: kitchen, cashier, service and driver cannot reach the owner routes; every role reaches its own record',async()=>{
 for(const role of ['kitchen','cashier','staff','driver']){
  for(const path of ['/api/staff/list','/api/staff/get','/api/staff/export','/api/staff/save-employment','/api/staff/contract','/api/staff/save-employer']){
   const r=await call(path,{recordId:RECORD,recordIds:[RECORD]},{role});
   assert.equal(r.status,403,`${role} ${path}`);assert.ok(!r.calls.some(c=>c.path.includes('staff_record')),'no staff RPC');
  }
  const db=database();db.add();
  const mine=await call('/api/staff/mine',{},{role,user:EMPLOYEE,db});
  assert.equal(mine.status,200);assert.equal(mine.body.linked,true);
  const status=await call('/api/staff/mine-status',{},{role,user:EMPLOYEE,db});
  assert.equal(status.status,200);assert.deepEqual(status.body,{linked:true,status:'in_progress'});
 }
});

test('list: plain fields only; no value and no envelope in the response or the log',async()=>{
 const db=await filled();
 assert.ok(db.records.get(RECORD).employeeCt&&db.records.get(RECORD).employmentCt);
 const r=await call('/api/staff/list',{},{db});
 assert.equal(r.status,200);
 assert.equal(r.body.records.length,1);
 const rec=r.body.records[0];
 assert.deepEqual([rec.firstName,rec.lastName,rec.status],['Ali','Muster','submitted']);
 assert.ok(!('employeeCt' in rec)&&!('employeeSensitiveCt' in rec)&&!('employmentCt' in rec));
 assert.ok(!r.text.includes('v1.k2.'),'an envelope left the Worker');
 noSecrets(r.text,'list response');noSecrets(r.logs.join('\n'),'log');
 assert.deepEqual(r.rpc('list_staff_records_v1'),[{p_actor_user_id:OWNER,p_tenant_id:TENANT,p_source:'admin_ui'}]);
});

test('save-self: validated, encrypted per section with tenant/record AAD, missing fields by name, answer masked, nothing in the log',async()=>{
 // As create left it: the owner part's missing names are kept, the employee's are recomputed.
 const db=database();db.add({missingFields:['taxId','payAmount']});
 const bad=await call('/api/staff/save-self',{fields:{taxId:'86095742718',iban:'DE00'}},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(bad.status,400);assert.deepEqual(Object.keys(bad.body.fields).sort(),['iban','taxId']);
 assert.ok(!bad.calls.some(c=>c.path.includes('staff_record')),'no RPC for invalid input');
 noSecrets(bad.text,'error');

 const r=await call('/api/staff/save-self',{fields:employeeInput,submit:true},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(r.status,200,r.text);
 const [read]=r.rpc('staff_record_for_self_v1');
 assert.deepEqual(read.p_fields,model.EMPLOYEE_VISIBLE);
 const [save]=r.rpc('save_staff_record_self_v1');
 assert.match(save.p_employee_ct,ENVELOPE_DB);assert.match(save.p_employee_sensitive_ct,ENVELOPE_DB);
 noSecrets(JSON.stringify(save),'RPC arguments');
 assert.equal(save.p_submit,true);assert.equal(save.p_ifsg_certificate_date,'2026-10-20');
 assert.ok(save.p_fields.includes('taxId')&&save.p_fields.includes('iban'));
 assert.ok(save.p_missing_fields.includes('payAmount'),'the owner part is still missing');
 assert.ok(save.p_missing_fields.includes('residenceCopyOnFile'));
 assert.deepEqual(r.body.missingFields,[]);
 const r2=await ring();
 const employee=await staffCrypto.decryptEnvelope(r2,ctx(),save.p_employee_ct);
 assert.equal(employee.taxId,TAX_ID);assert.equal(employee.svNumber,SV);assert.ok(!('iban' in employee),'IBAN is in the short-retention envelope');
 const sensitive=await staffCrypto.decryptEnvelope(r2,ctx({section:'employee_sensitive'}),save.p_employee_sensitive_ct);
 assert.deepEqual([sensitive.iban,sensitive.churchTax,sensitive.childrenCount],[IBAN,'keine',1]);
 await rejectsWith(staffCrypto.decryptEnvelope(r2,ctx({tenantId:OTHER_TENANT}),save.p_employee_ct),'decrypt_failed');
 assert.equal(r.body.values.taxId,'•••••••2719');assert.equal(r.body.values.iban.slice(-4),'3000');
 for(const v of [TAX_ID,SV,IBAN])assert.ok(!r.text.includes(v),'unmasked identifier in the self answer');
 assert.equal(r.body.values.birthPlace,'Izmir','his own other values are shown as entered');
 noSecrets(r.logs.join('\n'),'log');

 // A later partial save keeps the rest (the employee never sends the masked values back).
 const again=await call('/api/staff/save-self',{fields:{city:'Potsdam'}},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(again.status,200);
 const [save2]=again.rpc('save_staff_record_self_v1');
 assert.deepEqual(save2.p_fields,['city']);assert.equal(save2.p_employee_sensitive_ct,null,'untouched section is kept');
 const employee2=await staffCrypto.decryptEnvelope(r2,ctx(),save2.p_employee_ct);
 assert.deepEqual([employee2.city,employee2.taxId],['Potsdam',TAX_ID]);
});

test('mine: {linked:false} on an account without a record (counter tablet); masked values for the employee; no owner part',async()=>{
 const none=await call('/api/staff/mine',{},{role:'cashier',user:'99999999-0000-4000-8000-000000000009'});
 assert.equal(none.status,200);assert.deepEqual(none.body,{linked:false});
 const db=await filled();
 const r=await call('/api/staff/mine',{},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(r.status,200);assert.equal(r.body.linked,true);
 assert.equal(r.body.values.taxId,'•••••••2719');assert.equal(r.body.values.city,'Berlin');
 assert.ok(!('payAmount' in r.body.values)&&!('jobTitle' in r.body.values));
 assert.ok(!r.text.includes('v1.k2.'));noSecrets(r.logs.join('\n'),'log');
});

test('mine-status: linked and status only, for the navigation; nothing decrypted, no envelope, no viewed event',async()=>{
 const none=await call('/api/staff/mine-status',{},{role:'cashier',user:'99999999-0000-4000-8000-000000000009'});
 assert.equal(none.status,200);assert.deepEqual(none.body,{linked:false});
 const db=await filled();
 const before=db.events.length;
 const r=await call('/api/staff/mine-status',{},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(r.status,200);assert.deepEqual(r.body,{linked:true,status:'submitted'});
 assert.deepEqual(r.calls.filter(c=>c.path.includes('staff_record')).map(c=>c.path.split('/rpc/')[1]),['staff_record_status_for_self_v1']);
 assert.deepEqual(r.rpc('staff_record_status_for_self_v1'),[{p_actor_user_id:EMPLOYEE,p_tenant_id:TENANT,p_source:'admin_ui'}]);
 assert.equal(db.events.length,before,'the status question logged an event');
 assert.ok(!r.text.includes('v1.k2.'));noSecrets(r.text,'status response');noSecrets(r.logs.join('\n'),'log');
 // The real view still goes through /api/staff/mine and is logged.
 const view=await call('/api/staff/mine',{},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(view.status,200);
 assert.deepEqual(db.events.slice(before).map(e=>e.action),['viewed']);
 // Exited from the exit date on; the status call needs no key.
 db.records.get(RECORD).exitDate='2026-10-31';
 const exited=await call('/api/staff/mine-status',{},{role:'cashier',user:EMPLOYEE,db,environment:base});
 assert.equal(exited.status,200);assert.deepEqual(exited.body,{linked:true,status:'exited'});
});

test('get: owner sees every value, the RPC logs the shown field names; envelope of another tenant does not open',async()=>{
 const db=await filled();
 const r=await call('/api/staff/get',{recordId:RECORD},{db});
 assert.equal(r.status,200);
 assert.deepEqual([r.body.values.taxId,r.body.values.iban,r.body.values.payAmount,r.body.values.weeklyHours],[TAX_ID,IBAN,14.5,20]);
 assert.deepEqual(r.body.unreadable,[]);
 assert.deepEqual(r.rpc('staff_record_for_manager_v1')[0].p_fields,model.ALL_FIELD_NAMES);
 assert.ok(!r.text.includes('v1.k2.'));noSecrets(r.logs.join('\n'),'log');

 // The same ciphertext under another restaurant's record id: unreadable, and a save is refused instead of overwriting.
 const moved=database();moved.add({...db.records.get(RECORD),id:RECORD2});
 const g=await call('/api/staff/get',{recordId:RECORD2},{db:moved});
 assert.equal(g.status,200);assert.deepEqual(g.body.unreadable.sort(),['employee','employee_sensitive','employment']);
 assert.equal(g.body.values.taxId,undefined);
 const s=await call('/api/staff/save-employment',{recordId:RECORD2,fields:{payAmount:15}},{db:moved});
 assert.equal(s.status,503);assert.equal(s.body.code,'staff_decrypt_failed');assert.deepEqual(s.rpc('save_staff_record_employment_v1'),[]);
});

test('save-employment: the owner part encrypted, the employee part untouched, plain fields and missing names; answer without values',async()=>{
 const db=await filled();
 const before=db.records.get(RECORD).employeeCt;
 const r=await call('/api/staff/save-employment',{recordId:RECORD,fields:{payAmount:15,ifsgBriefingDate:'2026-11-01',residenceCopyOnFile:true,taxId:TAX_ID}},{db});
 assert.equal(r.status,400);assert.equal(r.body.fields.taxId,model.FIELD_ERRORS.not_allowed);
 const ok2=await call('/api/staff/save-employment',{recordId:RECORD,fields:{payAmount:15,ifsgBriefingDate:'2026-11-01',residenceCopyOnFile:true}},{db});
 assert.equal(ok2.status,200,ok2.text);
 const [save]=ok2.rpc('save_staff_record_employment_v1');
 assert.deepEqual(save.p_fields.sort(),['ifsgBriefingDate','payAmount','residenceCopyOnFile']);
 assert.deepEqual(save.p_missing_fields,[]);assert.equal(save.p_residence_copy_on_file,true);
 assert.deepEqual(ok2.rpc('staff_record_for_manager_v1')[0].p_fields,[]);
 assert.equal(db.records.get(RECORD).employeeCt,before);
 const employment=await staffCrypto.decryptEnvelope(await ring(),ctx({section:'employment'}),save.p_employment_ct);
 assert.deepEqual([employment.payAmount,employment.jobTitle],[15,'Küchenhilfe']);
 assert.ok(!('values' in ok2.body));noSecrets(ok2.text,'answer');
});

test('rotation: a save moves a section written with the old key to the current key; an unknown key counts as lost',async()=>{
 const db=database();db.add();
 const oldRing=await staffCrypto.staffKeyring(`k1:${OLD_KEY}`);
 db.records.get(RECORD).employeeCt=await staffCrypto.encryptEnvelope(oldRing,ctx(),{taxId:TAX_ID,city:'Berlin'});
 const rotated={...env,STAFF_DATA_KEY:`k2:${KEY},k1:${OLD_KEY}`};
 const r=await call('/api/staff/save-self',{fields:{phone:'+49 30 123456'}},{role:'cashier',user:EMPLOYEE,db,environment:rotated});
 assert.equal(r.status,200,r.text);
 const [save]=r.rpc('save_staff_record_self_v1');
 assert.equal(staffCrypto.envelopeKeyId(save.p_employee_ct),'k2');
 assert.equal((await staffCrypto.decryptEnvelope(await ring(),ctx(),save.p_employee_ct)).taxId,TAX_ID);

 db.records.get(RECORD).employeeCt=await staffCrypto.encryptEnvelope(oldRing,ctx(),{taxId:TAX_ID});
 const lost=await call('/api/staff/mine',{},{role:'cashier',user:EMPLOYEE,db});
 assert.equal(lost.status,200);assert.deepEqual(lost.body.unreadable,['employee']);assert.equal(lost.body.values.taxId,undefined);
});

test('STAFF_DATA_KEY missing: the list works, reading and saving answer 503 with the setup hint and nothing is written',async()=>{
 const db=await filled();
 const noKey={...base};
 assert.equal((await call('/api/staff/list',{},{db,environment:noKey})).status,200);
 for(const [path,body,role,user] of [['/api/staff/get',{recordId:RECORD},'owner',OWNER],['/api/staff/mine',{},'cashier',EMPLOYEE],
  ['/api/staff/save-self',{fields:{city:'X'}},'cashier',EMPLOYEE],['/api/staff/export',{recordIds:[RECORD]},'owner',OWNER]]){
  const r=await call(path,body,{db,role,user,environment:noKey});
  assert.equal(r.status,503,path);assert.equal(r.body.code,'staff_key_missing');assert.match(r.body.error,/STAFF_DATA_KEY/);
  assert.ok(!r.calls.some(c=>c.path.includes('staff_record')),`${path} reached the database`);
 }
 assert.deepEqual((await call('/api/staff/mine-status',{},{db,role:'cashier',user:EMPLOYEE,environment:noKey})).body,{linked:true,status:'submitted'},
  'the navigation status needs no key');
 const bad=await call('/api/staff/get',{recordId:RECORD},{db,environment:{...base,STAFF_DATA_KEY:'k1:short'}});
 assert.equal(bad.body.code,'staff_key_invalid');assert.ok(!bad.text.includes('short'));
});

test('export: CSV download for the tax advisor, decrypted, logged with the column field names, never stored',async()=>{
 const db=await filled();
 const r=await call('/api/staff/export',{recordIds:[RECORD]},{db});
 assert.equal(r.status,200);
 assert.equal(r.headers.get('content-type'),'text/csv; charset=utf-8');
 assert.match(r.headers.get('content-disposition'),/^attachment; filename="personalbogen-\d{4}-\d{2}-\d{2}\.csv"$/);
 assert.equal(r.headers.get('cache-control'),'no-store');
 assert.ok(r.text.startsWith('﻿Nachname;Vorname;'));
 assert.ok(r.text.includes(`;${TAX_ID};`)&&r.text.includes(`;${IBAN};`)&&r.text.includes(';14,5;'));
 assert.ok(!r.text.includes('v1.k2.'));
 assert.deepEqual(r.rpc('export_staff_records_v1')[0].p_fields,model.CSV_FIELD_NAMES);
 assert.deepEqual(r.rpc('export_staff_records_v1')[0].p_record_ids,[RECORD]);
 noSecrets(r.logs.join('\n'),'log');
 assert.ok(!r.headers.get('content-disposition').includes('keine'),'no church tax in the file name');
 const none=await call('/api/staff/export',{recordIds:[]},{db});
 assert.equal(none.status,400);assert.equal(none.body.code,'invalid_records');
});

test('create: team invitation (default Kasse), record linked to it, owner part and missing fields saved, mail sent, token never returned',async()=>{
 const db=database();
 const r=await call('/api/staff/create',{email:'neu@example.test',fields:{firstName:'Neu',lastName:'Kraft',startDate:'2026-12-01',weeklyHours:'12',payType:'stunde',payAmount:13.9}},{db});
 assert.equal(r.status,200,r.text);
 assert.deepEqual(r.rpc('create_tenant_invitation_v1')[0],{p_actor_user_id:OWNER,p_tenant_id:TENANT,p_email:'neu@example.test',p_role:'cashier',p_source:'admin_ui'});
 const [created]=r.rpc('create_staff_record_v1');
 assert.deepEqual([created.p_invitation_id,created.p_first_name,created.p_start_date,created.p_weekly_hours],[INVITATION,'Neu','2026-12-01',12]);
 const [save]=r.rpc('save_staff_record_employment_v1');
 assert.match(save.p_employment_ct,ENVELOPE_DB);assert.ok(save.p_missing_fields.includes('taxId')&&save.p_missing_fields.includes('jobTitle'));
 assert.ok(!save.p_missing_fields.includes('payAmount'));
 assert.deepEqual((await staffCrypto.decryptEnvelope(await ring(),ctx({recordId:RECORD2,section:'employment'}),save.p_employment_ct)),{payType:'stunde',payAmount:13.9});
 assert.ok(r.calls.some(c=>c.host==='api.resend.com'));
 assert.equal(r.body.sent,true);assert.equal(r.body.invitation.id,INVITATION);assert.ok(!r.text.includes('f'.repeat(64)),'token returned');
 assert.equal(r.body.record.missingFields.length,save.p_missing_fields.length);

 const noName=await call('/api/staff/create',{email:'neu@example.test',fields:{firstName:'Neu'}},{db:database()});
 assert.equal(noName.status,400);assert.ok(noName.body.fields.lastName);assert.deepEqual(noName.calls.map(c=>c.path),['/rest/v1/rpc/get_tenant_access_v1']);
});

test('create: a failed first save of the owner part and missing fields is retried once; two failures answer 502',async()=>{
 const flaky=failures=>{const db=database();const real=db.handlers.save_staff_record_employment_v1;let left=failures;
  db.handlers.save_staff_record_employment_v1=a=>left-->0?refuse('upstream','XX000',500):real(a);return db};
 const fields={firstName:'Neu',lastName:'Kraft',startDate:'2026-12-01',weeklyHours:'12'};
 const once=await call('/api/staff/create',{fields},{db:flaky(1)});
 assert.equal(once.status,200,once.text);assert.equal(once.rpc('save_staff_record_employment_v1').length,2);
 assert.ok(once.db.records.get(RECORD2).missingFields.includes('taxId'));assert.ok(once.body.record.missingFields.includes('taxId'));
 const twice=await call('/api/staff/create',{fields},{db:flaky(2)});
 assert.equal(twice.status,502);assert.match(twice.body.error,/erneut speichern/);assert.equal(twice.rpc('save_staff_record_employment_v1').length,2);
});

test('status, exit and deletion: the RPC refusals reach the owner in German; final deletion is owner-only in the database',async()=>{
 const db=await filled();
 db.records.get(RECORD).status='in_progress';
 const check=await call('/api/staff/check',{recordId:RECORD},{db});
 assert.equal(check.status,409);assert.equal(check.body.code,'invalid_status_change');
 db.records.get(RECORD).status='submitted';
 const ok2=await call('/api/staff/check',{recordId:RECORD},{db});
 assert.equal(ok2.status,200);assert.equal(ok2.body.record.status,'checked');assert.deepEqual(ok2.rpc('set_staff_record_status_v1')[0].p_status,'checked');
 const exit=await call('/api/staff/exit',{recordId:RECORD,exitDate:'2026-13-01'},{db});
 assert.equal(exit.status,400);assert.deepEqual(exit.rpc('staff_record_exit_v1'),[]);
 const exited=await call('/api/staff/exit',{recordId:RECORD,exitDate:'2027-03-31'},{db});
 assert.equal(exited.status,200);assert.equal(exited.rpc('staff_record_exit_v1')[0].p_exit_date,'2027-03-31');
 const del=await call('/api/staff/delete',{recordId:RECORD},{role:'admin',db});
 assert.equal(del.status,403);assert.equal(del.body.code,'owner_only');
 const ev=await call('/api/staff/events',{recordId:RECORD},{db});
 assert.equal(ev.status,200);assert.ok(ev.body.events.some(e=>e.action==='edited'));noSecrets(ev.text,'events');
 const missing=await call('/api/staff/get',{recordId:'not-a-uuid'},{db});
 assert.equal(missing.status,400);
});

test('contract: only the contract values, decrypted and logged as viewed with their names and the contract marker; employer from the restaurant',async()=>{
 const db=await filled();
 const emp=await call('/api/staff/save-employment',{recordId:RECORD,fields:{fixedTermUntil:'2027-11-14',probationMonths:3,weekendWork:true,holidayWork:false,lateShiftUntil:'22:00'}},{db});
 assert.equal(emp.status,200,emp.text);
 const r=await call('/api/staff/contract',{recordId:RECORD},{db});
 assert.equal(r.status,200,r.text);
 const [read]=r.rpc('staff_record_for_manager_v1');
 assert.deepEqual(read.p_fields,[...contractModel.CONTRACT_FIELDS,'contract']);
 assert.equal(read.p_source,'admin_ui');
 assert.deepEqual(db.events.at(-1),{action:'viewed',record:RECORD,actor:OWNER,fields:[...contractModel.CONTRACT_FIELDS,'contract']});
 for(const name of Object.keys(r.body.values))assert.ok(contractModel.CONTRACT_FIELDS.includes(name),`${name} is not a contract field`);
 assert.deepEqual([r.body.values.firstName,r.body.values.street,r.body.values.birthDate,r.body.values.jobTitle,r.body.values.payAmount,r.body.values.weeklyHours],
  ['Ali','Musterweg 1','1990-04-12','Küchenhilfe',14.5,20]);
 assert.deepEqual([r.body.values.fixedTermUntil,r.body.values.probationMonths,r.body.values.weekendWork,r.body.values.holidayWork,r.body.values.lateShiftUntil],
  ['2027-11-14',3,true,false,'22:00']);
 for(const v of [TAX_ID,SV,IBAN,'Izmir','AOK Nordost','Aufenthaltserlaubnis','1234567'])assert.ok(!r.text.includes(v),`contract answer contains ${v}`);
 assert.ok(!r.text.includes('v1.k2.'),'an envelope left the Worker');
 assert.deepEqual(r.body.employer,{name:'Testimbiss',ownerName:null,addressLine1:'Beispielweg 2',addressLine2:null,postalCode:'12345',city:'Musterstadt'});
 assert.deepEqual(r.rpc('staff_employer_v1'),[{p_actor_user_id:OWNER,p_tenant_id:TENANT,p_source:'admin_ui'}]);
 assert.deepEqual(r.body.unreadable,[]);
 noSecrets(r.logs.join('\n'),'log');
 // The same document the browser prints: the values are in, the owner's name is still missing.
 const doc=contractModel.contractDocument(r.body.values,r.body.employer,'2026-11-05');
 assert.deepEqual(doc.missing,['Inhaber']);

 const missing=await call('/api/staff/contract',{recordId:'not-a-uuid'},{db});
 assert.equal(missing.status,400);assert.deepEqual(missing.rpc('staff_record_for_manager_v1'),[]);
 const noKey=await call('/api/staff/contract',{recordId:RECORD},{db,environment:base});
 assert.equal(noKey.status,503);assert.equal(noKey.body.code,'staff_key_missing');assert.ok(!noKey.calls.some(c=>c.path.includes('staff_')),'reached the database');
});

test('save-employer: the owner name trimmed, empty clears it, too long or not text is refused before the database',async()=>{
 const db=database();
 const r=await call('/api/staff/save-employer',{ownerName:'  Erika   Beispiel '},{db});
 assert.equal(r.status,200,r.text);
 assert.deepEqual(r.rpc('save_staff_employer_v1'),[{p_actor_user_id:OWNER,p_tenant_id:TENANT,p_owner_name:'Erika Beispiel',p_source:'admin_ui'}]);
 assert.equal(r.body.employer.ownerName,'Erika Beispiel');
 const cleared=await call('/api/staff/save-employer',{ownerName:''},{db});
 assert.equal(cleared.status,200);assert.equal(cleared.rpc('save_staff_employer_v1')[0].p_owner_name,null);
 for(const bad of ['x'.repeat(101),42,{name:'x'},'Erika\u0000B']){
  const b=await call('/api/staff/save-employer',{ownerName:bad},{db});
  assert.equal(b.status,400,JSON.stringify(bad));assert.equal(b.body.code,'invalid_owner_name');assert.deepEqual(b.rpc('save_staff_employer_v1'),[]);
 }
 const admin=await call('/api/staff/save-employer',{ownerName:'Erika Beispiel'},{db,role:'admin'});
 assert.equal(admin.status,200,'admins may set it too');
});
