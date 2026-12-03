// Age rule, parent/guardian confirmation and the registration on /schueler (docs/KUNDENKONTO_ALTER.md,
// docs/SCHUELERANGEBOT.md): the ordering Worker mails the guardian's link only for a signed-in customer and takes the
// guardian's click without login (POST /api/guardian/mail, /api/guardian/confirm); the e-mail says what is confirmed;
// the shop's client modules check the sign-up's age band, read the database's answers defensively and keep a new
// account's answers on the device; the /schueler form (student mark only since 202611172001; the raffle is /gewinnspiel)
// shows the guardian fields only where the account of a 14/15-year-old needs them, the lots of an existing raffle entry
// and the owner's newsletter box from 16. Mocked Supabase and Resend; no network, no real mail. The RPCs are tested in supabase/tests/student_registration.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadWorker} from './load-worker.mjs';
import {loadModule} from '../../admin/tests/load-module.mjs';

const worker=await loadWorker();
const mail=await loadModule('../../ordering/src/guardianMail.ts');
const G=await loadModule('../../ordering/src/guardian.ts');
const S=await loadModule('../../ordering/src/studentRegistration.ts');
const {default:StudentRegistration}=await loadModule('../../ordering/src/StudentRegistrationForm.tsx');
const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {JSDOM}=require('jsdom');

const RESEND_KEY='re_mock_0123456789abcdef';
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 RESEND_API_KEY:RESEND_KEY,NEWSLETTER_FROM:'Plattform <news@platform.example>',ASSETS:{fetch:()=>new Response('asset')}};
const TENANT='22222222-2222-4222-8222-222222222222';
const CUSTOMER='55555555-5555-4555-8555-555555555555';
const USER='66666666-6666-4666-8666-666666666666';
const TOKEN='d'.repeat(64);
const SHOP='https://koefteman.example';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const linkIssued=(over={})=>ok({status:'send',consentId:CUSTOMER,token:TOKEN,guardianName:'Eva Eltern',guardianEmail:'eltern@example.invalid',
 customerName:'Mia Minor',pending:{account:false,raffle:true},expiresAt:'2026-11-20T10:00:00Z',requestCount:1,tenantName:'Köfteman',
 timezone:'Europe/Berlin',sender:{name:'Köfteman',email:'hallo@koefteman.example',replyTo:'info@koefteman.example'},...over});

async function call(path,{body={tenantId:TENANT},headers={authorization:'Bearer '+'s'.repeat(40)},environment=env,replies={}}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));
  let key;
  if(url.host==='supabase.mock'&&url.pathname.startsWith('/rest/v1/rpc/'))key=url.pathname.slice('/rest/v1/rpc/'.length);
  else if(url.href==='https://supabase.mock/auth/v1/user')key='auth_user';
  else if(url.href==='https://api.resend.com/emails')key='resend';
  else throw new Error('unexpected request '+url.href);
  const entry={key,headers:Object.fromEntries(new Headers(init.headers).entries()),body:init.body?JSON.parse(init.body):null};calls.push(entry);
  const reply=replies[key]??(key==='auth_user'?()=>ok({id:USER,email:'mia@example.invalid',email_confirmed_at:'2026-11-13T10:00:00Z'})
   :key==='request_guardian_confirmation_v1'?linkIssued:key==='resend'?()=>ok({id:'re_1'}):null);
  if(!reply)throw new Error('unexpected request '+key);
  return reply(entry);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`${SHOP}${path}`,{method:'POST',headers:{origin:SHOP,'content-type':'application/json','cf-ray':'8b1c2d3e4f5a6b7c-FRA',...headers},
   body:JSON.stringify(body)}),environment);
  return {status:res.status,body:await res.json(),calls,logs,mails:calls.filter(c=>c.key==='resend')};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}

test('guardian mail: the session decides whose guardian gets the link; one Resend mail, sender and idempotency per link',async()=>{
 const r=await call('/api/guardian/mail');
 assert.equal(r.status,200);assert.deepEqual(r.body,{status:'sent',expiresAt:'2026-11-20T10:00:00Z'});
 assert.deepEqual(r.calls.find(c=>c.key==='request_guardian_confirmation_v1').body,{p_tenant_id:TENANT,p_user_id:USER});
 assert.equal(r.mails.length,1);
 const m=r.mails[0];
 assert.equal(m.headers.authorization,'Bearer '+RESEND_KEY);assert.equal(m.headers['idempotency-key'],`guardian-confirmation/${CUSTOMER}/1`);
 assert.deepEqual(m.body.to,['eltern@example.invalid']);assert.equal(m.body.from,'"Köfteman" <hallo@koefteman.example>');assert.equal(m.body.reply_to,'info@koefteman.example');
 assert.match(m.body.text,new RegExp(`${SHOP}/eltern/bestaetigen#token=${TOKEN}`));
 assert.ok(!r.body.token&&!JSON.stringify(r.body).includes(TOKEN),'the token never reaches the child');
 assert.ok(!r.logs.join('\n').includes('eltern@')&&!r.logs.join('\n').includes(TOKEN),'no address or token in the log');
});

test('guardian mail: refusals before the database; the database\'s answers in German',async()=>{
 assert.equal((await call('/api/guardian/mail',{headers:{}})).status,401);
 assert.equal((await call('/api/guardian/mail',{headers:{origin:'https://evil.example',authorization:'Bearer '+'s'.repeat(40)}})).status,403);
 assert.equal((await call('/api/guardian/mail',{body:{tenantId:'nope'}})).status,400);
 const limited=await call('/api/guardian/mail',{replies:{request_guardian_confirmation_v1:()=>ok({status:'rate_limited',retryAfterSeconds:90})}});
 assert.equal(limited.status,429);assert.equal(limited.body.retryAfterSeconds,90);assert.equal(limited.mails.length,0);
 for(const [status,code] of [['not_requested',404],['already_confirmed',409],['closed',410]]){
  const r=await call('/api/guardian/mail',{replies:{request_guardian_confirmation_v1:()=>ok({status})}});
  assert.equal(r.status,code,status);assert.equal(r.body.code,status);assert.equal(r.mails.length,0);
 }
 const noKey=await call('/api/guardian/mail',{environment:{...env,RESEND_API_KEY:undefined}});
 assert.equal(noKey.status,503);
 const failed=await call('/api/guardian/mail',{replies:{resend:()=>ok({message:'down'},500)}});
 assert.equal(failed.status,502);assert.match(failed.body.error,/Eltern/);
});

test('guardian confirm: the token is the credential; results without the token or the address',async()=>{
 const r=await call('/api/guardian/confirm',{headers:{},body:{token:TOKEN},replies:{confirm_guardian_v1:()=>ok({status:'confirmed',tenantName:'Köfteman',
  customerName:'Mia Minor',confirmed:{account:true,raffle:true}})}});
 assert.equal(r.status,200);assert.deepEqual(r.body,{status:'confirmed',tenantName:'Köfteman',customerName:'Mia Minor',confirmed:{account:true,raffle:true}});
 assert.deepEqual(r.calls.map(c=>c.key),['confirm_guardian_v1']);assert.deepEqual(r.calls[0].body,{p_token:TOKEN});
 assert.equal((await call('/api/guardian/confirm',{headers:{},body:{token:'kurz'}})).status,404);
 assert.equal((await call('/api/guardian/confirm',{headers:{},body:{token:TOKEN},replies:{confirm_guardian_v1:()=>ok({status:'expired',tenantName:'K'})}})).status,410);
 assert.equal((await call('/api/guardian/confirm',{headers:{},body:{token:TOKEN},replies:{confirm_guardian_v1:()=>ok({status:'invalid'})}})).status,404);
 const onsite=await call('/api/guardian/confirm',{headers:{},body:{token:TOKEN},replies:{confirm_guardian_v1:()=>ok({status:'raffle_onsite',tenantName:'K',customerName:'Mia',confirmed:{account:false,raffle:true}})}});
 assert.equal(onsite.status,200);assert.deepEqual(onsite.body,{status:'raffle_onsite',tenantName:'K',customerName:'Mia',confirmed:{account:false,raffle:false}});
 assert.equal((await call('/api/guardian/confirm',{headers:{},body:{token:TOKEN},replies:{confirm_guardian_v1:()=>ok({},500)}})).status,503);
});

test('guardian e-mail: formal address; names what the click confirms; account only, raffle only or both',()=>{
 const base={tenantName:'Köfteman',timezone:'Europe/Berlin',expiresAt:'2026-11-20T10:00:00Z',guardianName:'Eva Eltern',customerName:'Mia'};
 const links=mail.guardianLinks('https://koefteman.de/',TOKEN);
 assert.deepEqual(links,{confirm:`https://koefteman.de/eltern/bestaetigen#token=${TOKEN}`,terms:'https://koefteman.de/teilnahme'});
 const both=mail.guardianMail({...base,pending:{account:true,raffle:true}},links);
 assert.equal(both.subject,'Bitte bestätigen: das Kundenkonto und die Teilnahme an der Verlosung von Mia bei Köfteman');
 assert.match(both.text,/Guten Tag Eva Eltern,/);assert.match(both.text,/14 oder 15/);assert.match(both.text,/unter 18/);assert.match(both.text,/20\. November 2026 um 11:00 Uhr|20\. November 2026, 11:00 Uhr/);
 const account=mail.guardianMail({...base,pending:{account:true,raffle:false}},links);
 assert.doesNotMatch(account.text,/Verlosung|teilnahme/);assert.match(account.subject,/das Kundenkonto von Mia/);
 const raffle=mail.guardianMail({...base,customerName:null,guardianName:'',pending:{account:false,raffle:true}},links);
 assert.match(raffle.text,/^Guten Tag,/);assert.match(raffle.text,/Ihr Kind hat sich bei Köfteman für das Schülerangebot registriert/);assert.match(raffle.text,/teilnahme/);
 const evil=mail.guardianMail({...base,customerName:'<b>x</b>',pending:{account:true,raffle:false}},links);
 assert.ok(!evil.html.includes('<b>x</b>'),'names are escaped');
});

test('client: the age in years and the group derived from it at the boundaries (10, 13/14, 15/16, 17/18, 110, invalid)',()=>{
 // Every new account gives its age in years (owner, 01.12.2026): a whole number from 10 to 110.
 assert.deepEqual(['10','13','14','15','16','17','18','110'].map(G.ageBandOf),['under_14','under_14','14_15','14_15','16_17','16_17','18_plus','18_plus']);
 assert.deepEqual(['','9','111','abc','17.5','-17','1e2',' 17 '].map(G.ageBandOf),[null,null,null,null,null,null,null,'16_17']);
 assert.deepEqual([10,110,9,111,null,undefined,'017'].map(G.parseAgeYears),[10,110,null,null,null,null,17]);
 assert.deepEqual([13,14,17,18].map(G.ageBandForYears),['under_14','14_15','16_17','18_plus']);
 assert.equal(G.ageBandForYears(17.5),null);assert.equal(G.ageBandForYears(null),null);
 assert.equal(G.ageYearsProblem(''),'Bitte gib dein Alter an.');
 assert.equal(G.ageYearsProblem('9'),'Bitte gib dein Alter in ganzen Jahren an (10 bis 110).');
 assert.equal(G.ageYearsProblem('111'),G.AGE_INVALID_TEXT);assert.equal(G.ageYearsProblem('abc'),G.AGE_INVALID_TEXT);
 assert.equal(G.ageYearsProblem('10'),G.UNDER_14_TEXT);assert.equal(G.ageYearsProblem('13'),G.UNDER_14_TEXT);
 assert.equal(G.ageYearsProblem('14'),null);assert.equal(G.ageYearsProblem('110'),null);
});

test('client: sign-up age, the account status, the confirmation page text, the order guard',async()=>{
 assert.equal(G.signupAgeProblem('',true),'Bitte gib dein Alter an.');
 assert.equal(G.signupAgeProblem('13',true),G.UNDER_14_TEXT);
 assert.match(G.signupAgeProblem('14',false),/mindestens 16 oder meine Eltern/);
 assert.equal(G.signupAgeProblem('16',true),null);assert.equal(G.signupAgeProblem('18',true),null);
 assert.equal(G.signupAgeProblem('200',true),G.AGE_INVALID_TEXT);
 assert.deepEqual(['14','17','18','110','13','','abc'].map(G.signupAgeMetadata),
  [{age_years:14,age_group:'14_15'},{age_years:17,age_group:'16_17'},{age_years:18,age_group:'18_plus'},{age_years:110,age_group:'18_plus'},{},{},{}]);
 assert.deepEqual(['14_15','16_17','18_plus','16_plus','x'].map(g=>G.toAccountStatus({ageCheck:'active',ageGroup:g}).ageGroup),['14_15','16_17','18_plus','16_plus',null],'16_plus of older accounts is read');
 assert.deepEqual([17,'17',300,null].map(y=>G.toAccountStatus({ageCheck:'active',ageGroup:'16_17',ageYears:y}).ageYears),[17,null,null,null],'the age read defensively');
 assert.equal(G.toAccountStatus({ageCheck:'not_needed',ageRule:true}).ageRule,true);assert.equal(G.toAccountStatus({ageCheck:'not_needed'}).ageRule,false);
 assert.deepEqual(['14_15','16_17','18_plus','16_plus',null].map(G.isMinorAgeGroup),[true,true,false,false,false]);
 assert.equal(G.toAccountStatus({ageCheck:'weird'}),null);
 const waiting=G.toAccountStatus({ageCheck:'awaiting_guardian',ageGroup:'14_15',ageYears:15,guardian:{name:'Eva',email:'e@example.invalid',forAccount:true,requestedAt:null}});
 assert.deepEqual(waiting.guardian,{name:'Eva',email:'e@example.invalid',forAccount:true,forRaffle:false,requestedAt:null,linkExpired:false,accountConfirmedAt:null,raffleConfirmedAt:null});
 assert.equal(G.accountActive(waiting),false);assert.equal(G.accountActive(null),true,'unreadable status blocks nothing');
 assert.equal(G.accountActive({ageCheck:'not_needed',ageGroup:null,ageYears:null,ageRule:false,guardian:null}),true);
 assert.equal(await G.loadAccountStatus({rpc:async()=>({data:null,error:{code:'PGRST202'}})},TENANT),null);
 assert.equal(G.isAccountInactiveError({code:'22023',hint:'account_inactive'}),true);assert.equal(G.isAccountInactiveError({code:'22023'}),false);
 assert.equal(G.isGuardianConfirmRoute('/Eltern/bestaetigen/'),true);assert.equal(G.guardianToken('#token='+TOKEN),TOKEN);assert.equal(G.guardianToken('#token=x'),null);
 assert.deepEqual(G.guardianConfirmText({status:'confirmed',customerName:'Mia',tenantName:'K',confirmed:{account:true,raffle:true}}),
  {title:'Danke!',text:'Ihr Einverständnis ist gespeichert. Jetzt kann Mia mit dem Kundenkonto bestellen.'});
 assert.deepEqual(G.guardianConfirmText({status:'already_confirmed',customerName:'Mia',tenantName:'K',confirmed:{account:false,raffle:true}}),
  {title:'Schon bestätigt.',text:'Sie haben bereits bestätigt.'},'the e-mail never confirms the raffle');
 assert.deepEqual(G.guardianConfirmText({status:'raffle_onsite',customerName:'Mia',tenantName:'K',confirmed:{account:false,raffle:false}}),
  {title:'Keine Bestätigung per E-Mail nötig.',text:'Für die Verlosung ist keine Bestätigung per E-Mail mehr nötig. Die Zustimmung geben Eltern persönlich bei uns am Wagen (Am Eleonorenring 45) mit der Einverständniserklärung.'});
 const onsite=await G.confirmGuardian(async()=>new Response(JSON.stringify({status:'raffle_onsite',tenantName:'K',customerName:'Mia',confirmed:{account:false,raffle:true}})),TOKEN);
 assert.deepEqual(onsite,{status:'raffle_onsite',customerName:'Mia',tenantName:'K',confirmed:{account:false,raffle:true}});
 assert.equal((await G.confirmGuardian(async()=>new Response(JSON.stringify({status:'raffle_irgendwas'})),TOKEN)).status,'unavailable');
 const declared=[];
 const db={rpc:async(name,args)=>{declared.push([name,args]);return{data:{status:'invalid_guardian',field:'same_email'},error:null}}};
 assert.deepEqual(await G.setMyAge(db,TENANT,15,' Eva ',' e@example.invalid '),{ok:false,error:'Bitte gib die E-Mail-Adresse deiner Eltern an, nicht deine eigene.'});
 assert.deepEqual(declared,[['set_my_age_v1',{p_tenant_id:TENANT,p_age_years:15,p_guardian_name:'Eva',p_guardian_email:'e@example.invalid'}]]);
 declared.length=0;
 assert.deepEqual(await G.setMyAge(db,TENANT,13),{ok:false,error:G.UNDER_14_TEXT});assert.deepEqual(await G.setMyAge(db,TENANT,111),{ok:false,error:G.AGE_INVALID_TEXT});
 assert.equal(declared.length,0,'under 14 and an implausible age are not sent');
 const answer=status=>({rpc:async(name,args)=>{declared.push([name,args]);return{data:{status,ageCheck:'active',ageGroup:'18_plus',ageYears:42,ageRule:true},error:null}}});
 const set42=await G.setMyAge(answer('declared'),TENANT,42,'Eva','e@example.invalid');
 assert.equal(set42.ok,true);assert.equal(set42.status.ageYears,42);
 assert.deepEqual(declared.at(-1),['set_my_age_v1',{p_tenant_id:TENANT,p_age_years:42,p_guardian_name:null,p_guardian_email:null}],'no guardian details from 16');
 assert.deepEqual(await G.setMyAge(answer('age_locked'),TENANT,16),{ok:false,error:G.AGE_LOCKED_TEXT});
 assert.deepEqual(await G.setMyAge(answer('under_14'),TENANT,14),{ok:false,error:G.UNDER_14_TEXT});
 assert.deepEqual(await G.setMyAge({rpc:async()=>({data:null,error:{code:'22023'}})},TENANT,14),{ok:false,error:G.AGE_INVALID_TEXT});
 const sent=[];
 const result=await G.requestGuardianMail(async(url,init)=>{sent.push([url,init.headers.authorization,init.body]);return ok({error:'Gerade erst verschickt.',retryAfterSeconds:60},429)},TENANT,'tok');
 assert.deepEqual(result,{ok:false,error:'Gerade erst verschickt.',retryAfterSeconds:60});
 assert.deepEqual(sent,[['/api/guardian/mail','Bearer tok',JSON.stringify({tenantId:TENANT})]]);
});

test('/schueler client: the form check, the answers kept on the device, the database\'s answer read defensively',async()=>{
 const form={age:'14',isStudent:true,terms:true,guardianName:'Eva',guardianEmail:'eva@example.invalid',needsGuardian:true};
 assert.equal(S.studentFormProblem(form),null);
 assert.match(S.studentFormProblem({...form,age:''}),/Alter/);
 assert.equal(S.studentFormProblem({...form,age:'111'}),G.AGE_INVALID_TEXT);
 assert.equal(S.studentFormProblem({...form,age:'16',lockedBand:'14_15'}),G.AGE_LOCKED_TEXT,'a declared 14/15 stays 14/15');
 assert.equal(S.studentFormProblem({...form,age:'15',lockedBand:'14_15'}),null);
 assert.match(S.studentFormProblem({...form,isStudent:false}),/Ich bin Schüler\/in/);
 assert.match(S.studentFormProblem({...form,guardianName:' '}),/Namen/);
 assert.match(S.studentFormProblem({...form,guardianEmail:'eva'}),/E-Mail-Adresse deiner Eltern/);
 assert.equal(S.studentFormProblem({...form,age:'17',guardianName:'',guardianEmail:'',needsGuardian:false}),null,'16/17: no guardian details');
 assert.equal(S.studentFormProblem({...form,age:'18',guardianName:'',guardianEmail:'',needsGuardian:false}),null,'no guardian from 18');
 // The guardian's e-mail only for the account of a 14/15-year-old that still needs it.
 const acct=ageCheck=>({account:{ageCheck,ageGroup:'14_15',guardian:null}});
 assert.deepEqual([['14_15',null,false],['14_15',acct('active'),true],['14_15',acct('awaiting_guardian'),true],['14_15',acct('undeclared'),true],
  ['14_15',acct('not_needed'),true],['16_17',null,false],['18_plus',acct('awaiting_guardian'),true]].map(([b,self,signedIn])=>S.needsAccountGuardian(b,self,signedIn)),
  [true,false,true,true,false,false,false]);
 assert.match(S.studentFormProblem({...form,terms:false}),/Datenschutzhinweise/);
 assert.equal(S.RAFFLE_TERMS_VERSION,'teilnahme-2026-11-25');
 assert.equal(S.studentFormProblem({...form,age:'13'}),G.UNDER_14_TEXT,'online only from 14; under 14 gets no account');
 assert.deepEqual(['14_15','16_17','18_plus',null].map(S.showsNewsletter),[false,true,true,false]);
 const store=new Map();const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 S.savePendingAnswers(storage,{ageYears:15,guardianName:'Eva',guardianEmail:'eva@example.invalid',newsletter:true,termsVersion:S.RAFFLE_TERMS_VERSION},' Kid@Example.invalid ');
 assert.deepEqual(S.readPendingAnswers(storage,'kid@example.INVALID'),{ageYears:15,guardianName:'Eva',guardianEmail:'eva@example.invalid',newsletter:false,termsVersion:'teilnahme-2026-11-25'},'no newsletter under 16; same address in any case');
 assert.equal(S.readPendingAnswers(storage,'sibling@example.invalid'),null,'answers of another account on this device are not used');
 assert.equal(S.readPendingAnswers(storage,null),null,'no address, no answers');
 assert.equal(S.readPendingAnswers(storage,'kid@example.invalid',Date.now()+8*24*3600*1000),null,'older than a week');
 S.clearPendingAnswers(storage);assert.equal(S.readPendingAnswers(storage,'kid@example.invalid'),null);
 store.set('koefteman.schueler.pending.v1',JSON.stringify({ageBand:'16_17',termsVersion:'x',email:'kid@example.invalid',savedAt:Date.now()}));
 assert.equal(S.readPendingAnswers(storage,'kid@example.invalid'),null,'answers kept with an age group (before the age in years) are asked again');
 store.set('koefteman.schueler.pending.v1',JSON.stringify({ageYears:13,termsVersion:'x',email:'kid@example.invalid',savedAt:Date.now()}));
 assert.equal(S.readPendingAnswers(storage,'kid@example.invalid'),null,'under 14 is never kept');
 const self=S.toStudentSelf({student:{source:'self',since:'2026-11-13T10:00:00Z',validUntil:'2027-07-31'},removed:false,raffleOpen:true,termsVersion:'teilnahme-2026-11-16',
  raffle:{participantNumber:12,underEighteen:true,status:'awaiting_guardian',stamps:3,lots:4,maxStampLots:10,guardianOnsite:{consentedOn:null}},account:{ageCheck:'active',ageGroup:'16_plus',guardian:null}});
 assert.deepEqual(self.raffle,{participantNumber:12,underEighteen:true,status:'awaiting_guardian',stamps:3,lots:4,adultConfirmed:false,source:'schueler',guardianOnsite:{consentedOn:null}});
 assert.deepEqual(S.toStudentSelf({...self,raffle:{participantNumber:5,underEighteen:false,status:'awaiting_adult',stamps:1,lots:2,maxStampLots:10,adultConfirmed:false,source:'online'}}).raffle,
  {participantNumber:5,underEighteen:false,status:'awaiting_adult',stamps:1,lots:2,adultConfirmed:false,source:'online',guardianOnsite:null},'waiting for 18+');
 assert.deepEqual(S.toStudentSelf({...self,raffle:{participantNumber:3,underEighteen:false,status:'active',stamps:'x',lots:-1,guardianOnsite:{consentedOn:'2026-11-16'}}}).raffle,
  {participantNumber:3,underEighteen:false,status:'active',stamps:0,lots:1,adultConfirmed:false,source:'schueler',guardianOnsite:null},'read defensively; no consent shown for adults');
 // The raffle box: extra lots up to 10, the lots, the owner's wording for a minor without the in-person consent.
 assert.deepEqual(S.raffleSummary(self.raffle),{stamps:'3 Extra-Lose',lots:'4 Lose',ok:false,status:'Für die Verlosung: Eltern-Zustimmung vor Ort am Wagen nötig',
  hint:'Komm mit Mama, Papa oder deinem Erziehungsberechtigten zum Wagen (Am Eleonorenring 45). Sie unterschreiben dort die Einverständniserklärung. Deine Lose sammelst du bis dahin schon.'});
 assert.deepEqual(S.raffleSummary({...self.raffle,status:'active',stamps:14,lots:15,guardianOnsite:{consentedOn:'2026-11-20'}}),
  {stamps:'14 Extra-Lose',lots:'15 Lose',ok:true,status:'Deine Lose zählen in der Ziehung am 05.12.2026.',hint:'Eltern-Zustimmung vor Ort erteilt am 20.11.2026.'});
 assert.deepEqual(S.raffleSummary({...self.raffle,underEighteen:false,status:'active',stamps:0,lots:1,guardianOnsite:null}),
  {stamps:'0 Extra-Lose',lots:'1 Los',ok:true,status:'Deine Lose zählen in der Ziehung am 05.12.2026.',hint:null});
 assert.equal(S.raffleSummary({...self.raffle,stamps:1,lots:2}).stamps,'1 Extra-Los','no maximum: every Köfte im Brot counts');
 assert.equal(S.raffleSummary({...self.raffle,status:'excluded'}).ok,false);
 const adult=S.raffleSummary({...self.raffle,underEighteen:false,status:'awaiting_adult',guardianOnsite:null});
 assert.equal(adult.ok,false);assert.equal(adult.status,'Bitte bestätige: Ich bin mindestens 18 Jahre alt.');assert.match(adult.hint,/auch die schon gesammelten/);
 assert.equal(S.declaredAgeBand(self),null,'16+ account chooses freely');
 assert.equal(S.declaredAgeBand(S.toStudentSelf({...self,account:{ageCheck:'awaiting_guardian',ageGroup:'14_15',guardian:null}})),'14_15','declared 14/15 is preselected and fixed');
 assert.equal(S.declaredAgeBand(S.toStudentSelf({...self,account:{ageCheck:'not_needed',ageGroup:null,guardian:null}})),null,'account from before the rule');
 assert.equal(S.declaredAgeBand(null),null);
 assert.equal(S.declaredAgeText(S.toStudentSelf({...self,account:{ageCheck:'active',ageGroup:'16_17',ageYears:17,guardian:null}})),'17','the account\'s age fills the field');
 assert.equal(S.declaredAgeText(self),'');
 assert.equal(self.raffle.participantNumber,12);assert.equal(S.germanDate(self.student.validUntil),'31.07.2027');
 assert.equal(S.needsGuardianMail(self),false,'the raffle never mails the parents');
 assert.equal(S.needsGuardianMail(S.toStudentSelf({...self,account:{ageCheck:'awaiting_guardian',ageGroup:'14_15',guardian:null}})),true,'the 14/15 account does');
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push([name,args]);return{data:{status:'registered',...self,raffle:{participantNumber:12,underEighteen:true,status:'awaiting_guardian'}},error:null}}};
 const r=await S.registerStudent(db,TENANT,{ageYears:18,guardianName:'Eva',guardianEmail:'eva@example.invalid',newsletter:false,termsVersion:S.RAFFLE_TERMS_VERSION});
 assert.equal(r.ok,true);
 assert.deepEqual(calls,[['register_as_student_v2',{p_tenant_id:TENANT,p_age_years:18,p_guardian_name:null,p_guardian_email:null,p_terms_version:'teilnahme-2026-11-25'}]]);
 calls.length=0;
 await S.registerStudent(db,TENANT,{ageYears:17,guardianName:'Eva',guardianEmail:'eva@example.invalid',newsletter:false,termsVersion:S.RAFFLE_TERMS_VERSION});
 assert.equal(calls[0][1].p_guardian_name,null,'16/17: no guardian details sent');
 calls.length=0;
 await S.registerStudent(db,TENANT,{ageYears:14,guardianName:' Eva ',guardianEmail:'eva@example.invalid',newsletter:false,termsVersion:S.RAFFLE_TERMS_VERSION});
 assert.deepEqual([calls[0][1].p_guardian_name,calls[0][1].p_guardian_email],['Eva','eva@example.invalid'],'14/15: the account\'s guardian');
 for(const [status,text] of [['outdated_terms',/neu/],['email_unconfirmed',/bestätige/],['under_14',/erst ab 14/]]){
  const refused=await S.registerStudent({rpc:async()=>({data:{status},error:null})},TENANT,{ageYears:18,guardianName:'',guardianEmail:'',newsletter:false,termsVersion:'x'});
  assert.equal(refused.ok,false);assert.match(refused.error,text);
 }
});

// The form in a browser-like DOM with a mocked Supabase: signed out, newsletter sign-up switched on.
async function mountForm(){
 const dom=new JSDOM('<!doctype html><html><body><section id="registrieren"><div id="root"></div></section></body></html>',{url:'https://koefteman.de/schueler',pretendToBeVisual:true});
 const saved={};
 for(const key of['window','document','navigator','location','HTMLElement','HTMLInputElement','Node','Event','MouseEvent','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','sessionStorage','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  if(value!==undefined)Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const signups=[];
 const supabase={
  from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:{id:TENANT,name:'Köfteman'},error:null})})})})}),
  rpc:async name=>name==='get_newsletter_signup_v1'?{data:{enabled:true,consentVersion:'nl-2026-10-28',consentText:'Ja, ich möchte den Newsletter von Köfteman …'},error:null}:{data:null,error:null},
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
   signUp:async args=>{signups.push(args);return{data:{session:null},error:null}}},
 };
 const {act}=require('react');const {createRoot}=require('react-dom/client');
 const root=createRoot(dom.window.document.getElementById('root'));
 await act(async()=>{root.render(h(StudentRegistration,{supabase}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
 const doc=dom.window.document;
 const click=async el=>act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))});
 const type=async(el,value)=>act(async()=>{const setter=Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set;setter.call(el,value);el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))});
 return{dom,doc,act,signups,click,type,text:()=>doc.getElementById('root').textContent,
  age:()=>doc.getElementById('sch-age'),
  async unmount(){await act(async()=>root.unmount());for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}dom.window.close()}};
}

test('/schueler form: student mark only, guardian fields only for a new 14/15 account, the owner\'s newsletter box from 16 (never ticked), the way to /gewinnspiel',async()=>{
 const v=await mountForm();
 try{
  assert.match(v.text(),/Ich bin Schüler\/in\./);assert.match(v.text(),/Ich habe die Datenschutzhinweise gelesen\./);
  assert.doesNotMatch(v.text(),/Teilnahmebedingungen|Los gratis/,'no raffle terms and no lot here any more');
  assert.match(v.text(),/Das Gewinnspiel ab 18 findest du auf koefteman\.de\/gewinnspiel\./);
  assert.ok(v.doc.querySelector('a[href="/gewinnspiel"]'));
  assert.equal(v.doc.querySelector('.sch-reg-guardian'),null);assert.equal(v.doc.querySelector('.sch-reg-newsletter'),null);
  assert.deepEqual([v.age().type,v.age().min,v.age().max,v.age().value],['number','10','110',''],'the age as a number, empty');
  assert.equal(v.doc.querySelector('.sch-reg-age-options'),null,'no ranges to choose any more');
  await v.type(v.age(),'13');
  assert.match(v.text(),/Ein Kundenkonto gibt es erst ab 14 Jahren\./);assert.equal(v.doc.querySelector('.sch-reg-submit').disabled,true,'no account under 14');
  await v.type(v.age(),'14');
  assert.ok(v.doc.querySelector('.sch-reg-guardian input[type=email]'),'guardian fields at 14/15 (new account)');assert.match(v.text(),/Erst dann ist dein Konto aktiv/);
  assert.doesNotMatch(v.text(),/zum Wagen/,'no raffle consent on /schueler');
  assert.equal(v.doc.querySelector('.sch-reg-newsletter'),null,'no newsletter under 16');
  await v.type(v.age(),'17');
  assert.equal(v.doc.querySelector('.sch-reg-guardian'),null,'nothing about parents at 16/17');
  const box=v.doc.querySelector('.sch-reg-newsletter');
  assert.ok(box,'newsletter box from 16');
  assert.match(box.textContent,/Keine Aktion mehr verpassen\?/);
  assert.match(box.textContent,/Freiwillig – für das Gewinnspiel brauchst du das nicht\. Aber wenn du willst, sagen wir dir per E-Mail Bescheid, sobald es neue Schüler-Angebote und Aktionen gibt\. Abmelden geht jederzeit mit einem Klick\./);
  assert.match(box.textContent,/Ja, informiert mich über neue Angebote \(Newsletter\)\./);
  assert.equal(box.querySelector('input[type=checkbox]').checked,false,'not pre-ticked');
  await v.type(v.age(),'18');
  assert.equal(v.doc.querySelector('.sch-reg-guardian'),null);assert.ok(v.doc.querySelector('.sch-reg-newsletter'));
  // Submitting without the ticks says what is missing and creates no account.
  await v.act(async()=>{v.doc.querySelector('.sch-reg-form').dispatchEvent(new v.dom.window.Event('submit',{bubbles:true,cancelable:true}))});
  assert.match(v.text(),/Ich bin Schüler\/in/);assert.equal(v.signups.length,0);
 }finally{await v.unmount()}
});

// Mein Konto → Daten: an existing account adds or corrects its age in years (set_my_age_v1); the group follows.
test('Mein Konto: an existing account adds or corrects its age; under 14 and an implausible age are not sent; 14/15 asks for the parents',async()=>{
 const {AccountAgeSection}=await loadModule('../../ordering/src/GuardianViews.tsx');
 const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{url:'https://koefteman.de/?account=1',pretendToBeVisual:true});
 const saved={};
 for(const key of['window','document','navigator','location','HTMLElement','HTMLInputElement','Node','Event','MouseEvent','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','sessionStorage','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  if(value!==undefined)Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const calls=[],changes=[];
 const supabase={rpc:async(name,args)=>{calls.push([name,args]);return{data:{status:'declared',ageCheck:'active',ageGroup:'16_17',ageYears:args.p_age_years,ageRule:true,guardian:null},error:null}}};
 const {act}=require('react');const {createRoot}=require('react-dom/client');
 const root=createRoot(dom.window.document.getElementById('root'));
 const status={ageCheck:'active',ageGroup:'18_plus',ageYears:null,ageRule:true,guardian:null};
 await act(async()=>{root.render(h(AccountAgeSection,{supabase,tenantId:TENANT,accessToken:'tok',status,onChange:s=>changes.push(s)}))});
 const doc=dom.window.document;const text=()=>doc.getElementById('root').textContent;
 const input=doc.getElementById('account-age-years');
 const type=async value=>act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new dom.window.Event('input',{bubbles:true}))});
 const submit=async()=>act(async()=>{doc.querySelector('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}))});
 try{
  assert.match(text(),/Gespeichert: 18 oder älter\./,'an existing account keeps its group until it gives its age');
  assert.deepEqual([input.type,input.min,input.max,input.value],['number','10','110','']);
  await submit();assert.match(text(),/Bitte gib dein Alter an\./);
  await type('13');assert.match(text(),/erst ab 14 Jahren/);assert.equal(doc.querySelector('button[type=submit]').disabled,true);
  await type('111');await submit();assert.match(text(),/10 bis 110/);
  await type('15');assert.ok(doc.querySelector('.guardian-fields input[type=email]'),'14/15: the parents confirm the account');
  await type('17');assert.equal(doc.querySelector('.guardian-fields'),null);
  assert.equal(calls.length,0,'nothing sent so far');
  await submit();
  assert.deepEqual(calls,[['set_my_age_v1',{p_tenant_id:TENANT,p_age_years:17,p_guardian_name:null,p_guardian_email:null}]]);
  assert.equal(changes.at(-1).ageGroup,'16_17');assert.equal(changes.at(-1).ageYears,17);
  assert.match(text(),/Dein Alter ist gespeichert\./);
 }finally{await act(async()=>root.unmount());for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}dom.window.close()}
});
