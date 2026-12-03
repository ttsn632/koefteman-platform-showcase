// Forgotten-password recovery (src/passwordRecovery.ts): the redirect target follows the app's own origin, the
// recovery link is recognised in every form Supabase sends it, requesting a link never reveals whether an
// account exists, and saving the new password maps Supabase's answers. Recording fake of supabase.auth; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/passwordRecovery.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const r=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));

const url=href=>{const u=new URL(href);return {pathname:u.pathname,search:u.search,hash:u.hash}};
const apiError=(status,code,message='x')=>({name:'AuthApiError',status,code,message});
function fakeAuth({reset=()=>({error:null}),verify=()=>({error:null}),session={user:{id:'u1'}},update=()=>({error:null})}={}){
 const calls=[];
 return {calls,
  async resetPasswordForEmail(email,options){calls.push(['reset',email,options]);return reset(email)},
  async verifyOtp(params){calls.push(['verify',params]);return verify(params)},
  async getSession(){calls.push(['getSession']);return {data:{session}}},
  async updateUser(attributes){calls.push(['update',attributes]);return update(attributes)}};
}
const quiet=async fn=>{const warn=console.warn;console.warn=()=>{};try{return await fn()}finally{console.warn=warn}};

test('the link goes back to the requesting host, for every tenant and the admin, never to a fixed domain',()=>{
 for(const origin of ['https://koefteman.de','https://bestellen.koefteman.de','https://admin.koefteman.example','https://restaurant-b.example','http://localhost:5173'])
  assert.equal(r.recoveryRedirectUrl(origin),`${origin}/passwort-neu`);
 assert.equal(r.recoveryRedirectUrl('https://bestellen.koefteman.de/'),'https://bestellen.koefteman.de/passwort-neu');
});

test('the recovery return is read from the URL Supabase redirects to',()=>{
 const read=href=>r.readRecoveryReturn(url(href));
 // Default template: Supabase verified the link and put the recovery session in the hash.
 assert.deepEqual(read('https://admin.koefteman.example/passwort-neu#access_token=a&refresh_token=b&expires_in=3600&token_type=bearer&type=recovery'),{kind:'session'});
 // Site URL fallback (redirect target not allow-listed): still a recovery, on the root path.
 assert.deepEqual(read('https://koefteman.de/#access_token=a&type=recovery'),{kind:'session'});
 // Recommended template: token hash, verified only on save.
 assert.deepEqual(read('https://bestellen.koefteman.de/passwort-neu?token_hash=abc123&type=recovery'),{kind:'token',tokenHash:'abc123'});
 assert.deepEqual(read('https://bestellen.koefteman.de/passwort-neu#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'),{kind:'expired'});
 assert.deepEqual(read('http://localhost:5173/passwort-neu/'),{kind:'missing'});
 // Everything else is not a recovery: normal pages, sign-up confirmations, errors elsewhere.
 for(const href of ['https://bestellen.koefteman.de/','https://bestellen.koefteman.de/?account=1','https://bestellen.koefteman.de/#access_token=a&type=signup',
  'https://bestellen.koefteman.de/?token_hash=abc&type=signup','https://bestellen.koefteman.de/?type=recovery','https://admin.koefteman.example/#error=access_denied&error_code=otp_expired',
  'https://bestellen.koefteman.de/impressum'])
  assert.equal(read(href),null,href);
});

test('requesting a link: one neutral confirmation for every Supabase answer, so nobody learns whether an account exists',async()=>{
 const answers=[
  ['sent',()=>({error:null})],
  ['unknown address (Supabase answers 200 and sends nothing)',()=>({data:{},error:null})],
  ['mail delivery failed (only happens for existing accounts)',()=>({error:apiError(500,'unexpected_failure','Error sending recovery email')})],
  ['per-address resend limit (only for existing accounts)',()=>({error:apiError(429,'over_email_send_rate_limit')})],
  ['request limit',()=>({error:apiError(429,'over_request_rate_limit')})],
 ];
 const messages=new Set();
 for(const [label,reset] of answers){
  const auth=fakeAuth({reset});
  const result=await quiet(()=>r.requestPasswordReset(auth,'  Kunde@Example.de ','https://bestellen.koefteman.de'));
  assert.equal(result.ok,true,label);messages.add(result.message);
  assert.deepEqual(auth.calls,[['reset','Kunde@Example.de',{redirectTo:'https://bestellen.koefteman.de/passwort-neu'}]],label);
 }
 assert.deepEqual([...messages],[r.RECOVERY_TEXTS.sent]);
 assert.match(r.RECOVERY_TEXTS.sent,/^Wenn ein Konto mit dieser E-Mail-Adresse existiert/);
});

test('requesting a link: an invalid address is caught before Supabase, a lost connection is reported as such',async()=>{
 for(const email of ['','kunde','kunde@','kunde@example',' @example.de']){
  const auth=fakeAuth();
  assert.deepEqual(await r.requestPasswordReset(auth,email,'https://admin.koefteman.example'),{ok:false,message:r.RECOVERY_TEXTS.invalidEmail},email);
  assert.equal(auth.calls.length,0);
 }
 const offline=fakeAuth({reset:()=>({error:{name:'AuthRetryableFetchError',status:0,message:'Failed to fetch'}})});
 assert.deepEqual(await r.requestPasswordReset(offline,'a@example.de','https://admin.koefteman.example'),{ok:false,message:r.RECOVERY_TEXTS.offline});
 const thrown=fakeAuth({reset:()=>{throw new TypeError('Failed to fetch')}});
 assert.deepEqual(await r.requestPasswordReset(thrown,'a@example.de','https://admin.koefteman.example'),{ok:false,message:r.RECOVERY_TEXTS.offline});
});

test('new password: length and repetition are checked before anything is sent',async()=>{
 const auth=fakeAuth();
 const session={kind:'session'};
 assert.deepEqual(await r.saveNewPassword(auth,session,'kurz123','kurz123'),{ok:false,message:r.RECOVERY_TEXTS.tooShort,next:session});
 assert.deepEqual(await r.saveNewPassword(auth,session,'x'.repeat(73),'x'.repeat(73)),{ok:false,message:r.RECOVERY_TEXTS.tooLong,next:session});
 assert.deepEqual(await r.saveNewPassword(auth,session,'neues-passwort','neues-passwort!'),{ok:false,message:r.RECOVERY_TEXTS.mismatch,next:session});
 assert.equal(auth.calls.length,0);
 assert.equal(r.newPasswordProblem('12345678','12345678'),null);
 assert.equal(r.newPasswordProblem('x'.repeat(72),'x'.repeat(72)),null);
});

test('new password from a recovery session: only the password is updated',async()=>{
 const auth=fakeAuth();
 assert.deepEqual(await r.saveNewPassword(auth,{kind:'session'},'neues-passwort','neues-passwort'),{ok:true});
 assert.deepEqual(auth.calls,[['getSession'],['update',{password:'neues-passwort'}]]);
 const gone=fakeAuth({session:null});
 assert.deepEqual(await r.saveNewPassword(gone,{kind:'session'},'neues-passwort','neues-passwort'),{ok:false,message:r.RECOVERY_TEXTS.expired,next:{kind:'expired'}});
 assert.deepEqual(gone.calls,[['getSession']]);
});

test('new password from a token link: verified on save, and a verified token is not verified twice',async()=>{
 const auth=fakeAuth();
 assert.deepEqual(await r.saveNewPassword(auth,{kind:'token',tokenHash:'abc'},'neues-passwort','neues-passwort'),{ok:true});
 assert.deepEqual(auth.calls,[['verify',{token_hash:'abc',type:'recovery'}],['update',{password:'neues-passwort'}]]);
 const used=fakeAuth({verify:()=>({error:apiError(403,'otp_expired')})});
 assert.deepEqual(await r.saveNewPassword(used,{kind:'token',tokenHash:'abc'},'neues-passwort','neues-passwort'),{ok:false,message:r.RECOVERY_TEXTS.expired,next:{kind:'expired'}});
 assert.equal(used.calls.some(c=>c[0]==='update'),false);
 // Token accepted, password refused: the next attempt reuses the session instead of the spent token.
 const weak=fakeAuth({update:()=>({error:apiError(422,'weak_password')})});
 assert.deepEqual(await r.saveNewPassword(weak,{kind:'token',tokenHash:'abc'},'passwort','passwort'),{ok:false,message:r.RECOVERY_TEXTS.weakPassword,next:{kind:'session'}});
});

test('new password: Supabase refusals become German messages',async()=>{
 const cases=[
  [apiError(422,'same_password'),r.RECOVERY_TEXTS.samePassword,{kind:'session'}],
  [apiError(422,'weak_password'),r.RECOVERY_TEXTS.weakPassword,{kind:'session'}],
  [apiError(403,'session_not_found'),r.RECOVERY_TEXTS.expired,{kind:'expired'}],
  [apiError(401,'bad_jwt'),r.RECOVERY_TEXTS.expired,{kind:'expired'}],
  [{name:'AuthRetryableFetchError',status:0,message:'Failed to fetch'},r.RECOVERY_TEXTS.offline,{kind:'session'}],
  [apiError(500,'unexpected_failure'),r.RECOVERY_TEXTS.failed,{kind:'session'}],
 ];
 for(const [error,message,next] of cases){
  const auth=fakeAuth({update:()=>({error})});
  assert.deepEqual(await r.saveNewPassword(auth,{kind:'session'},'neues-passwort','neues-passwort'),{ok:false,message,next},error.code??error.name);
 }
 for(const kind of ['expired','missing']){
  const auth=fakeAuth();
  assert.deepEqual(await r.saveNewPassword(auth,{kind},'neues-passwort','neues-passwort'),{ok:false,message:r.RECOVERY_TEXTS[kind],next:{kind}});
  assert.equal(auth.calls.length,0);
 }
});
