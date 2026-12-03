// DEV-014 legal texts: the IT-Recht Kanzlei (LTI) push adapter of the admin Worker against a mocked
// provider request and a mocked Supabase, and the admin go-live guard. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const load=file=>loadModule(`../src/${file}`);
const worker=(await load('worker.ts')).default;
const api=await load('legalSettingsApi.ts');
const env={VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',
 ASSETS:{fetch:()=>new Response('asset')}};
const TOKEN='a'.repeat(64);

// A mocked database: one paired restaurant (TOKEN), optionally suspended; records every RPC call.
function mockDb({suspended=false,storeFails=false}={}){
 const calls=[],stored=[];
 const fetch=async(url,init)=>{
  const u=String(url),body=JSON.parse(init.body);
  calls.push({url:u,headers:init.headers,body});
  const state=body.p_token!==TOKEN?'unauthorized':suspended?'suspended':'ok';
  if(u.endsWith('/rpc/check_legal_provider_token_v1'))return Response.json(state);
  if(u.endsWith('/rpc/receive_legal_provider_text_v1')){
   if(storeFails)return new Response('boom',{status:500});
   if(state==='ok')stored.push(body);
   return Response.json(state==='ok'?'stored':state);
  }
  throw new Error('unexpected request '+u);
 };
 return {calls,stored,fetch};
}
async function withDb(db,run){const previous=globalThis.fetch;globalThis.fetch=db.fetch;try{return await run()}finally{globalThis.fetch=previous}}

const field=(name,value)=>value===undefined?'':`<${name}>${value}</${name}>`;
function ltiXml({action='push',token=TOKEN,type='agb',title='Allgemeine Geschäftsbedingungen',html='<![CDATA[<h1>AGB</h1><p>Text</p>]]>',language='de',country='DE',version='1.0'}={}){
 return `<?xml version="1.0" encoding="UTF-8"?><api>${field('api_version',version)}${field('user_auth_token',token)}${field('action',action)}`+
  `${field('rechtstext_type',type)}${field('rechtstext_title',title)}${field('rechtstext_text','Text')}${field('rechtstext_html',html)}`+
  `${field('rechtstext_language',language)}${field('rechtstext_country',country)}${field('rechtstext_pdf','JVBERi0=')}</api>`;
}
const push=(xml,form=false)=>worker.fetch(new Request('https://admin.example/api/legal/itrk',{method:'POST',
 headers:{'content-type':form?'application/x-www-form-urlencoded':'text/xml'},body:form?new URLSearchParams({xml}).toString():xml}),env);
async function reply(response){
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-type'),/text\/xml/);
 const text=await response.text();
 const get=name=>text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]??null;
 return {text,status:get('status'),error:get('error'),message:get('error_message')};
}

test('push stores the text through the service-role RPC and answers success (raw XML and form field "xml")',async()=>{
 for(const form of [false,true]){
  const db=mockDb();
  const r=await reply(await withDb(db,()=>push(ltiXml(),form)));
  assert.equal(r.status,'success',r.text);
  assert.deepEqual(db.stored,[{p_provider:'itrk',p_token:TOKEN,p_type:'agb',p_title:'Allgemeine Geschäftsbedingungen',p_html:'<h1>AGB</h1><p>Text</p>'}]);
  assert.equal(db.calls[0].headers.authorization,'Bearer service');
 }
});

test('push decodes entity-encoded and URL-encoded HTML',async()=>{
 const db=mockDb();
 await withDb(db,()=>push(ltiXml({type:'widerruf',html:'&lt;p&gt;Widerruf &amp;amp; Muster&lt;/p&gt;'})));
 await withDb(db,()=>push(ltiXml({type:'datenschutz',html:'%3Cp%3EDaten+schutz%3C%2Fp%3E'})));
 assert.deepEqual(db.stored.map(s=>[s.p_type,s.p_html]),[['widerruf','<p>Widerruf &amp; Muster</p>'],['datenschutz','<p>Daten schutz</p>']]);
});

test('every legal text type the shop shows is accepted; other types answer error 4',async()=>{
 const db=mockDb();
 for(const type of ['impressum','datenschutz','agb','widerruf'])assert.equal((await reply(await withDb(db,()=>push(ltiXml({type}))))).status,'success',type);
 const r=await reply(await withDb(db,()=>push(ltiXml({type:'zahlungsbedingungen'}))));
 assert.equal(r.error,'4');
 assert.equal(db.stored.length,4);
});

test('an unknown token answers error 3 and stores nothing; a suspended restaurant is refused',async()=>{
 const db=mockDb();
 for(const action of ['push','getversion','getaccountlist']){
  const r=await reply(await withDb(db,()=>push(ltiXml({action,token:'b'.repeat(64)}))));
  assert.equal(r.error,'3',action);
 }
 assert.equal(db.stored.length,0);
 const suspended=mockDb({suspended:true});
 const r=await reply(await withDb(suspended,()=>push(ltiXml())));
 assert.equal(r.status,'error');
 assert.equal(r.error,'99');
 assert.equal(suspended.stored.length,0);
});

test('version and getaccountlist validate the token; the account list offers German texts for Germany',async()=>{
 const db=mockDb();
 assert.equal((await reply(await withDb(db,()=>push(ltiXml({action:'version'}))))).status,'success');
 assert.equal((await reply(await withDb(db,()=>push(ltiXml({action:'getversion'}))))).status,'success');
 const list=await reply(await withDb(db,()=>push(ltiXml({action:'getaccountlist'}))));
 assert.equal(list.status,'success');
 assert.match(list.text,/<accountid>0<\/accountid>.*<locale>de<\/locale>.*<country>DE<\/country>/);
 assert.equal(db.stored.length,0);
});

test('invalid requests answer the LTI error codes before anything is stored',async()=>{
 const db=mockDb();
 const cases=[
  [ltiXml({version:'2.0'}),'1'],[ltiXml({action:'delete'}),'10'],['not xml','12'],
  [ltiXml({language:''}),'9'],[ltiXml({language:'en'}),'82'],[ltiXml({country:'AT'}),'17'],
  [ltiXml({title:''}),'18'],[ltiXml({html:''}),'6'],[ltiXml({html:'<![CDATA[   ]]>'}),'6'],
  [ltiXml({title:'T'.repeat(201)}),'18'],[ltiXml({html:'<![CDATA[<p>'+'x'.repeat(300000)+'</p>]]>'}),'6'],
 ];
 for(const [xml,code] of cases)assert.equal((await reply(await withDb(db,()=>push(xml)))).error,code,xml.slice(0,120));
 assert.equal(db.stored.length,0);
});

test('title and HTML at the database limits (200 and 300000 characters, counted as characters) are stored',async()=>{
 const db=mockDb();
 const title='Ä'.repeat(199)+'😀',html='<p>'+'x'.repeat(300000-7)+'</p>';
 assert.equal((await reply(await withDb(db,()=>push(ltiXml({title,html:'<![CDATA['+html+']]>'}))))).status,'success');
 assert.deepEqual(db.stored.map(s=>[s.p_title,s.p_html.length]),[[title,300000]]);
});

test('a failing database answers error 50 without echoing the token; GET is refused; oversized bodies are rejected',async()=>{
 const errors=[];const previous=console.error;console.error=(...args)=>errors.push(JSON.stringify(args));
 try{
  const r=await reply(await withDb(mockDb({storeFails:true}),()=>push(ltiXml())));
  assert.equal(r.error,'50');
  assert.ok(!r.text.includes(TOKEN)&&!errors.join('').includes(TOKEN),'token must not be echoed or logged');
 }finally{console.error=previous}
 const get=await worker.fetch(new Request('https://admin.example/api/legal/itrk'),env);
 assert.equal(get.status,405);
 const db=mockDb();
 const big=await withDb(db,()=>push(ltiXml({html:'<![CDATA['+'x'.repeat(9*1024*1024)+']]>'})));
 assert.equal((await reply(big)).error,'12');
 assert.equal(db.calls.length,0);
});

test('a missing service configuration answers an error instead of calling the database',async()=>{
 const db=mockDb();
 const r=await reply(await withDb(db,()=>worker.fetch(new Request('https://admin.example/api/legal/itrk',{method:'POST',body:ltiXml()}),{...env,SUPABASE_SERVICE_ROLE_KEY:''})));
 assert.equal(r.error,'99');
 assert.equal(db.calls.length,0);
});

test('go-live guard: warns until a source provides all four texts',()=>{
 const settings=raw=>api.normalizeLegalSettings(raw);
 assert.equal(api.legalGoLiveWarning(null),null);
 assert.match(api.legalGoLiveWarning(settings({provider:'none',missing:['impressum','datenschutz','agb','widerruf'],goLiveReady:false})),/keine Quelle.*nicht live/);
 assert.match(api.legalGoLiveWarning(settings({provider:'itrk',itrk:{paired:false},missing:['agb','widerruf'],goLiveReady:false})),/nicht verbunden.*AGB, Widerrufsbelehrung/);
 assert.match(api.legalGoLiveWarning(settings({provider:'manual',missing:['impressum'],goLiveReady:false})),/Es fehlen noch: Impressum\. Der Shop darf so nicht live gehen\./);
 assert.equal(api.legalGoLiveWarning(settings({provider:'itrk',itrk:{paired:true},missing:[],goLiveReady:true})),null);
 // Unknown or malformed answers never count as ready.
 assert.equal(settings({provider:'evil',goLiveReady:'yes'}).goLiveReady,false);
 assert.deepEqual(settings(null).missing,['impressum','datenschutz','agb','widerruf']);
});

test('the admin UI calls the audited RPCs with source admin_ui',async()=>{
 const calls=[];const db={rpc:async(fn,args)=>{calls.push([fn,args]);return {data:fn==='create_legal_provider_token_v1'?{token:'t',settings:{provider:'itrk'}}:{provider:'manual'},error:null}}};
 await api.setLegalProvider(db,'tenant','manual');
 await api.saveManualLegalText(db,'tenant','agb','AGB','<p>x</p>');
 const created=await api.createItrkToken(db,'tenant');
 await api.revokeItrkToken(db,'tenant');
 assert.equal(created.token,'t');
 assert.deepEqual(calls.map(([fn,args])=>[fn,args.p_source]),[['set_tenant_legal_provider_v1','admin_ui'],['save_tenant_legal_text_v1','admin_ui'],
  ['create_legal_provider_token_v1','admin_ui'],['revoke_legal_provider_token_v1','admin_ui']]);
 const denied={rpc:async()=>({data:null,error:{code:'42501',message:'x'}})};
 await assert.rejects(api.loadLegalSettings(denied,'tenant'),/Nur Inhaber und Admins/);
});
