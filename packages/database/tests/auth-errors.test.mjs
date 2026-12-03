// Supabase Auth errors at sign-in and sign-up (src/authErrors.ts): Supabase's own rate limit (HTTP 429) and wrong
// credentials get neutral German texts that say nothing about whether an account exists. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/authErrors.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {AUTH_TEXTS,authErrorText,isAuthRateLimited}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));

test('Supabase rate limits are recognised by status or code',()=>{
 for(const error of [{status:429,message:'Request rate limit reached'},{code:'over_request_rate_limit'},{code:'over_email_send_rate_limit',status:429},
  {code:'over_sms_send_rate_limit'}])assert.equal(isAuthRateLimited(error),true,JSON.stringify(error));
 for(const error of [null,undefined,{status:400,code:'invalid_credentials'},{status:422,code:'weak_password'},{status:0}])
  assert.equal(isAuthRateLimited(error),false,JSON.stringify(error));
});

test('sign-in errors in German: rate limit and wrong credentials are neutral, others keep the message',()=>{
 assert.equal(authErrorText({status:429,code:'over_request_rate_limit',message:'Request rate limit reached'}),AUTH_TEXTS.rateLimited);
 assert.equal(AUTH_TEXTS.rateLimited,'Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.');
 assert.equal(authErrorText({status:400,code:'invalid_credentials',message:'Invalid login credentials'}),'E-Mail-Adresse oder Passwort ist falsch.');
 assert.equal(authErrorText({status:400,code:'email_not_confirmed',message:'Email not confirmed'}),'Email not confirmed');
 assert.equal(authErrorText({}),'Anmeldung fehlgeschlagen. Bitte erneut versuchen.');
});
