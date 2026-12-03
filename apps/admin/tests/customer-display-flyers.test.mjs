// Marketing › Kundendisplay (src/CustomerDisplayFlyers.tsx, src/flyerApi.ts, migration 202611301201, docs/KUNDENDISPLAY.md):
// owners and admins upload flyers into the business's folder of the public bucket, set the order, switch each on/off and
// limit it to days; the display shows the switched-on flyers within their days. Pure rules, the calls against a fake
// database and Storage, the page mounted in jsdom. Synthetic data only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const F=await loadModule('../src/flyerApi.ts');
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const row=(n,over={})=>({id:`f-${n}`,path:`${TENANT}/1111111${n}-2222-4333-8444-555555555555.webp`,width:2048,height:1536,title:`Flyer ${n}`,
 sort_order:n,is_active:true,active_from:null,active_until:null,created_at:'2026-11-30T10:00:00Z',...over});
const camel=r=>({id:r.id,path:r.path,width:r.width,height:r.height,title:r.title,sortOrder:r.sort_order,isActive:r.is_active,activeFrom:r.active_from,activeUntil:r.active_until});

// A fake Supabase client: the flyer table, the four RPCs and the Storage bucket, recording every call.
function fakeDb(rows,{failAdd=null}={}){
 const calls=[];const removed=[];const uploads=[];let list=rows.map(r=>({...r}));
 const db={calls,removed,uploads,
  from(table){calls.push({table});const q={};for(const m of ['select','eq','order'])q[m]=(...a)=>{calls.push({table,[m]:a});return q};
   q.then=(resolve,reject)=>Promise.resolve({data:table==='customer_display_flyers'?list.map(r=>({...r})):[],error:null}).then(resolve,reject);return q},
  async rpc(name,args){calls.push({rpc:name,args:structuredClone(args)});
   if(name==='add_customer_display_flyer_v1'){if(failAdd)return {data:null,error:failAdd};
    const r=row(9,{id:'f-new',path:args.p_path,width:args.p_width,height:args.p_height,title:args.p_title,sort_order:99});list.push(r);return {data:camel(r),error:null}}
   if(name==='update_customer_display_flyer_v1'){const r=list.find(x=>x.id===args.p_flyer_id);Object.assign(r,{title:args.p_title,is_active:args.p_is_active,active_from:args.p_active_from,active_until:args.p_active_until});return {data:camel(r),error:null}}
   if(name==='reorder_customer_display_flyers_v1'){list=args.p_flyer_ids.map((id,i)=>({...list.find(x=>x.id===id),sort_order:i}));return {data:list.map(camel),error:null}}
   if(name==='delete_customer_display_flyer_v1'){const r=list.find(x=>x.id===args.p_flyer_id);list=list.filter(x=>x!==r);return {data:{id:r.id,bucket:'customer-display-flyers',path:r.path},error:null}}
   return {data:null,error:{code:'PGRST202',message:'unknown'}}},
  storage:{from(bucket){return {
   async upload(path,blob,options){uploads.push({bucket,path,options});return {error:null}},
   async remove(paths){removed.push(...paths.map(p=>`${bucket}:${p}`));return {data:null,error:null}},
   async list(){return {data:[{name:'old-leftover.webp',created_at:'2026-11-29T08:00:00Z'},{name:'fresh.webp',created_at:new Date().toISOString()}],error:null}},
   getPublicUrl(path){return {data:{publicUrl:`https://supabase.mock/storage/v1/object/public/${bucket}/${path}`}}}}}}};
 return db;
}
const rpcs=(db,name)=>db.calls.filter(c=>c.rpc===name);

test('rules: status by on/off and days (inclusive), date range check, order moves, file check, object names',()=>{
 const today='2026-12-01';
 assert.deepEqual(F.flyerStatus({isActive:true,activeFrom:null,activeUntil:null},today),{shown:true,label:'Wird angezeigt'});
 assert.deepEqual(F.flyerStatus({isActive:false,activeFrom:null,activeUntil:null},today),{shown:false,label:'Ausgeschaltet'});
 assert.deepEqual(F.flyerStatus({isActive:true,activeFrom:'2026-12-02',activeUntil:null},today),{shown:false,label:'Ab 02.12.2026'});
 assert.deepEqual(F.flyerStatus({isActive:true,activeFrom:null,activeUntil:'2026-11-30'},today),{shown:false,label:'Abgelaufen (bis 30.11.2026)'});
 assert.equal(F.flyerStatus({isActive:true,activeFrom:today,activeUntil:today},today).shown,true,'first and last day count');
 assert.equal(F.dateRangeProblem('2026-12-02','2026-12-01'),'Der letzte Tag liegt vor dem ersten.');
 assert.equal(F.dateRangeProblem('2026-12-01','2026-12-01'),null);
 assert.equal(F.dateRangeProblem(null,'2026-12-01'),null);
 assert.deepEqual(F.movedIds(['a','b','c'],0,1),['b','a','c']);
 assert.deepEqual(F.movedIds(['a','b','c'],2,-1),['a','c','b']);
 assert.deepEqual(F.movedIds(['a','b','c'],0,-1),['a','b','c'],'the first cannot move up');
 assert.equal(F.flyerOrientation({width:1536,height:2048}),'Hochformat');
 assert.equal(F.flyerOrientation({width:2048,height:1536}),'Querformat');
 assert.match(F.flyerFileProblem({type:'application/pdf',size:10}),/Bild/);
 assert.match(F.flyerFileProblem({type:'image/png',size:41*1024*1024}),/40 MB/);
 assert.equal(F.flyerFileProblem({type:'image/heic',size:3e6}),null,'phone photos are converted before the upload');
 assert.equal(F.flyerObjectName(TENANT,'u-1','image/webp'),`${TENANT}/u-1.webp`);
 assert.equal(F.todayIn('Europe/Berlin',new Date('2026-11-30T23:30:00Z')),'2026-12-01','days in the business\'s time zone');
 assert.equal(F.normalizeFlyer({id:'x',path:'p',width:0,height:1}),null);
 assert.deepEqual(F.normalizeFlyer(row(1,{active_from:'2026-12-01',active_until:'bad'})),{id:'f-1',path:row(1).path,width:2048,height:1536,title:'Flyer 1',
  sortOrder:1,isActive:true,activeFrom:'2026-12-01',activeUntil:null});
});

test('calls: upload into the business\'s folder (never overwriting), then add; a refused add deletes the file; at most 30; delete removes the file',async()=>{
 const db=fakeDb([row(1)]);
 const image={blob:new Blob(['x'],{type:'image/webp'}),type:'image/webp',width:1536,height:2048};
 const added=await F.addFlyer(db,TENANT,image,'  Aktion Dezember ',[F.normalizeFlyer(row(1))],()=>'99999999-2222-4333-8444-555555555555');
 assert.deepEqual(db.uploads,[{bucket:'customer-display-flyers',path:`${TENANT}/99999999-2222-4333-8444-555555555555.webp`,options:{contentType:'image/webp',upsert:false,cacheControl:'31536000'}}]);
 assert.deepEqual(rpcs(db,'add_customer_display_flyer_v1')[0].args,{p_tenant_id:TENANT,p_path:`${TENANT}/99999999-2222-4333-8444-555555555555.webp`,
  p_width:1536,p_height:2048,p_title:'Aktion Dezember',p_source:'admin_ui'});
 assert.equal(added.title,'Aktion Dezember');
 assert.deepEqual(db.removed,[`customer-display-flyers:${TENANT}/old-leftover.webp`],'only an hour-old leftover is cleaned up before the upload');
 const refused=fakeDb([],{failAdd:{code:'42501',message:'permission denied'}});
 await assert.rejects(F.addFlyer(refused,TENANT,image,'x',[],()=>'88888888-2222-4333-8444-555555555555'),/Nur Inhaber und Admins/);
 assert.ok(refused.removed.includes(`customer-display-flyers:${TENANT}/88888888-2222-4333-8444-555555555555.webp`),'the uploaded file stays behind');
 const full=fakeDb([]);
 await assert.rejects(F.addFlyer(full,TENANT,image,'x',Array.from({length:30},(_,i)=>F.normalizeFlyer(row(i)))),/höchstens 30/);
 assert.equal(full.uploads.length,0,'nothing uploaded for a 31st flyer');
 const del=fakeDb([row(1)]);
 await F.deleteFlyer(del,TENANT,'f-1');
 assert.deepEqual(rpcs(del,'delete_customer_display_flyer_v1')[0].args,{p_tenant_id:TENANT,p_flyer_id:'f-1',p_source:'admin_ui'});
 assert.deepEqual(del.removed,[`customer-display-flyers:${row(1).path}`]);
 await assert.rejects(F.saveFlyer(del,TENANT,{...F.normalizeFlyer(row(2)),activeFrom:'2026-12-05',activeUntil:'2026-12-01'}),/letzte Tag/);
 assert.equal(rpcs(del,'update_customer_display_flyer_v1').length,0,'an impossible range is not sent');
});

async function type(page,input,value,event='input'){
 const {act}=require('react');
 await act(async()=>{Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new page.win.Event(event,{bubbles:true}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
}
const rows=page=>page.$$('.flyer-row');

test('page: the flyers in order with picture, status and format; on/off, days, order and delete save through the RPCs',async()=>{
 const db=fakeDb([row(1),row(2,{width:1536,height:2048,is_active:false}),row(3,{active_from:'2099-01-01'})]);
 const page=await mountComponent('CustomerDisplayFlyers.tsx',{db,tenantId:TENANT,role:'owner'});
 try{
  assert.deepEqual(rows(page).map(r=>r.querySelector('.flyer-title input').value),['Flyer 1','Flyer 2','Flyer 3']);
  assert.equal(rows(page)[0].querySelector('img').src,`https://supabase.mock/storage/v1/object/public/customer-display-flyers/${row(1).path}`);
  assert.deepEqual(rows(page).map(r=>r.querySelector('.flyer-status').textContent),['Wird angezeigt','Ausgeschaltet','Ab 01.01.2099']);
  assert.match(rows(page)[1].textContent,/Hochformat · 1536 × 2048 px/);
  assert.match(page.$('.flyers-summary').textContent,/Heute wird 1 Flyer angezeigt/);
  // On/off
  await page.click(rows(page)[1].querySelector('input[role="switch"]'));
  assert.deepEqual(rpcs(db,'update_customer_display_flyer_v1').at(-1).args,{p_tenant_id:TENANT,p_flyer_id:'f-2',p_title:'Flyer 2',p_is_active:true,
   p_active_from:null,p_active_until:null,p_source:'admin_ui'});
  assert.equal(rows(page)[1].querySelector('.flyer-status').textContent,'Wird angezeigt');
  // Days: a last day before the first is explained and not sent; a valid range is saved.
  const [from,until]=rows(page)[0].querySelectorAll('input[type="date"]');
  await type(page,until,'2026-12-01');
  const before=rpcs(db,'update_customer_display_flyer_v1').length;
  await type(page,from,'2026-12-24');
  assert.match(rows(page)[0].textContent,/Der letzte Tag liegt vor dem ersten/);
  assert.equal(rpcs(db,'update_customer_display_flyer_v1').length,before,'an impossible range was sent');
  await type(page,until,'2026-12-31');
  assert.deepEqual(rpcs(db,'update_customer_display_flyer_v1').at(-1).args.p_active_from,'2026-12-24');
  assert.deepEqual(rpcs(db,'update_customer_display_flyer_v1').at(-1).args.p_active_until,'2026-12-31');
  // Order: the first one down.
  await page.click(rows(page)[0].querySelector('button[aria-label="Flyer 1 nach hinten"]'));
  assert.deepEqual(rpcs(db,'reorder_customer_display_flyers_v1').at(-1).args.p_flyer_ids,['f-2','f-1','f-3']);
  assert.deepEqual(rows(page).map(r=>r.querySelector('.flyer-title input').value),['Flyer 2','Flyer 1','Flyer 3']);
  assert.ok(rows(page)[0].querySelector('button[aria-label="Flyer 2 nach vorne"]').disabled,'the first cannot move up');
  // Delete asks first.
  await page.click([...rows(page)[2].querySelectorAll('button')].find(b=>b.textContent.trim()==='Löschen'));
  assert.equal(rpcs(db,'delete_customer_display_flyer_v1').length,0,'deleted without asking');
  await page.click(page.button('Wirklich löschen'));
  assert.deepEqual(rpcs(db,'delete_customer_display_flyer_v1')[0].args.p_flyer_id,'f-3');
  assert.equal(rows(page).length,2);
  assert.ok(db.removed.includes(`customer-display-flyers:${row(3).path}`));
 }finally{await page.done()}
});

test('page: without flyers it says what the display shows instead (logo, menus, raffle; no referral flyer); staff cannot change anything',async()=>{
 const empty=await mountComponent('CustomerDisplayFlyers.tsx',{db:fakeDb([]),tenantId:TENANT,role:'owner'});
 try{
  assert.match(empty.$('.flyers-page').textContent,/Noch keine Flyer.*Logo, die Menüs aus dem Shop mit Foto und Preis und, solange es läuft, das Gewinnspiel/s);
  assert.doesNotMatch(empty.$('.flyers-page').textContent,/Freunde|Empfehl/);
  assert.ok(!empty.button('Flyer hochladen').disabled);
 }finally{await empty.done()}
 const db=fakeDb([row(1)]);
 const staff=await mountComponent('CustomerDisplayFlyers.tsx',{db,tenantId:TENANT,role:'staff'});
 try{
  assert.equal(staff.button('Flyer hochladen'),undefined);
  assert.ok(staff.$$('.flyer-row input, .flyer-row button').every(el=>el.disabled),'staff may change a flyer');
 }finally{await staff.done()}
});
