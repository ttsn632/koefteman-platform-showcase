// Forgotten password in the shop: the account login offers "Passwort vergessen?", the forgot form and the
// /passwort-neu page render their states, and the boot tells a recovery link from other auth returns.
// The shared logic is tested in packages/database/tests/password-recovery.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(new URL('../package.json',import.meta.url));
const srcDir=new URL('../src/',import.meta.url);
const sharedSource=new URL('../../../packages/database/src/passwordRecovery.ts',import.meta.url);
// Transpile the shop modules (not the entry or the Worker) and the shared module into a temp dir.
const dir=mkdtempSync(join(tmpdir(),'password-recovery-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const transpile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 .replace(/from ["']\.\/([A-Za-z]+)["']/g,"from './$1.mjs'")
 .replace(/from ["']@koefteman\/database\/password-recovery["']/g,"from './passwordRecoveryShared.mjs'")
 .replace(/from ["']@koefteman\/database\/auth-errors["']/g,"from './authErrorsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/vat["']/g,"from './ordersVatShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/options["']/g,"from './ordersOptionsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/menus["']/g,"from './ordersMenusShared.mjs'")
 .replace(/from ["']@koefteman\/shop-ui\/dialog["']/g,"from './shopUiDialog.mjs'")
 .replace(/from ["']@koefteman\/orders\/food["']/g,"from './ordersFoodShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/coming-soon["']/g,"from './ordersComingSoonShared.mjs'")
 .replace(/from ["']@koefteman\/database\/product-labels["']/g,"from './productLabelsShared.mjs'")
 .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
 .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
 .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
for(const file of readdirSync(srcDir).filter(f=>/\.tsx?$/.test(f)&&!['main.tsx','worker.ts'].includes(f)))
 writeFileSync(join(dir,file.replace(/\.tsx?$/,'.mjs')),transpile(readFileSync(new URL(file,srcDir),'utf8')));
writeFileSync(join(dir,'passwordRecoveryShared.mjs'),transpile(readFileSync(sharedSource,'utf8')));
writeFileSync(join(dir,'productLabelsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/productLabels.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'authErrorsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/authErrors.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersVatShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/vat.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersOptionsShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/options.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersMenusShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/menus.ts',import.meta.url),'utf8')).replace(/from ["']\.\/options(\.mjs)?["']/g,"from './ordersOptionsShared.mjs'"));
writeFileSync(join(dir,'shopUiDialog.mjs'),transpile(readFileSync(new URL('../../../packages/shop-ui/src/dialog.tsx',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersFoodShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/food.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersComingSoonShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/coming-soon.ts',import.meta.url),'utf8')));
const load=name=>import(pathToFileURL(join(dir,name)).href);
const {ForgotPassword,PasswordRecoveryPage}=await load('PasswordRecovery.mjs');
const {default:CustomerAccount}=await load('CustomerAccount.mjs');
const {RECOVERY_TEXTS}=await load('passwordRecoveryShared.mjs');
const {readAuthReturn}=await load('authReturn.mjs');
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const supabase={auth:{}};
const noop=()=>{};

test('the account login offers "Passwort vergessen?" next to registering',()=>{
 globalThis.localStorage??={getItem:()=>null,setItem:noop,removeItem:noop};
 const html=renderToStaticMarkup(h(CustomerAccount,{supabase,tenant:{id:'t1',name:'Teststube',currency:'EUR'},onBack:noop}));
 assert.match(html,/<h1>Einloggen\.<\/h1>/);
 assert.match(html,/<button class="text-button" type="button">Passwort vergessen\?<\/button>/);
 assert.match(html,/Noch kein Konto\? Registrieren/);
});

test('the forgot form has no <form> of its own, so inside the checkout it never submits the order',()=>{
 const html=renderToStaticMarkup(h(ForgotPassword,{supabase,initialEmail:'kunde@example.de',fieldsClassName:'account-fields forgot-fields',buttonClassName:'small-action',onBack:noop}));
 assert.doesNotMatch(html,/<form/);
 assert.match(html,/<label><span>E-Mail<\/span><input type="email" autoComplete="email" value="kunde@example.de"\/><\/label>/,'a visible label, not only a placeholder');
 assert.doesNotMatch(html,/placeholder=/);
 assert.match(html,/<button class="small-action" type="button">LINK SENDEN<\/button>/);
 assert.match(html,/Zurück zum Einloggen/);
});

test('/passwort-neu with a recovery session or token asks for the new password twice',()=>{
 for(const recovery of [{kind:'session'},{kind:'token',tokenHash:'abc'}]){
  const html=renderToStaticMarkup(h(PasswordRecoveryPage,{supabase,recovery,onDone:noop,onClose:noop}));
  assert.match(html,/<h1>Neues Passwort\.<\/h1>/);
  assert.equal(html.match(/type="password"[^>]*minLength="8" maxLength="72" autoComplete="new-password"/g)?.length,2);
  assert.match(html,/<label>Neues Passwort<input type="password"/);assert.match(html,/<label>Passwort wiederholen<input type="password"/);
  assert.doesNotMatch(html,/placeholder=/);
  assert.match(html,/PASSWORT SPEICHERN/);
  assert.match(html,/Abbrechen/);
 }
});

test('/passwort-neu with an expired link or without a link offers to request a new one',()=>{
 const expired=renderToStaticMarkup(h(PasswordRecoveryPage,{supabase,recovery:{kind:'expired'},onDone:noop,onClose:noop}));
 assert.match(expired,/<h1>Link ungültig\.<\/h1>/);
 assert.ok(expired.includes(RECOVERY_TEXTS.expired));
 assert.match(expired,/LINK SENDEN/);
 assert.doesNotMatch(expired,/type="password"/);
 const missing=renderToStaticMarkup(h(PasswordRecoveryPage,{supabase,recovery:{kind:'missing'},onDone:noop,onClose:noop}));
 assert.ok(missing.includes(RECOVERY_TEXTS.missing));
 assert.match(missing,/LINK SENDEN/);
});

test('boot: a recovery link opens the new-password page and never resumes the checkout; other auth returns still do',()=>{
 const read=href=>{const u=new URL(href);return readAuthReturn({pathname:u.pathname,search:u.search,hash:u.hash})};
 // Before this change every auth return (recovery included) signed the customer in and jumped to the checkout.
 assert.deepEqual(read('https://bestellen.koefteman.de/passwort-neu#access_token=a&refresh_token=b&type=recovery'),{recovery:{kind:'session'},social:null,resumesCheckout:false});
 assert.deepEqual(read('https://bestellen.koefteman.de/#access_token=a&type=recovery'),{recovery:{kind:'session'},social:null,resumesCheckout:false});
 assert.deepEqual(read('https://bestellen.koefteman.de/passwort-neu?token_hash=abc&type=recovery'),{recovery:{kind:'token',tokenHash:'abc'},social:null,resumesCheckout:false});
 assert.deepEqual(read('https://bestellen.koefteman.de/passwort-neu#error=access_denied&error_code=otp_expired'),{recovery:{kind:'expired'},social:null,resumesCheckout:false});
 // A confirmed sign-up keeps continuing to the checkout; a plain visit does nothing.
 assert.deepEqual(read('https://bestellen.koefteman.de/#access_token=a&refresh_token=b&type=signup'),{recovery:null,social:null,resumesCheckout:true});
 assert.deepEqual(read('https://bestellen.koefteman.de/?token_hash=abc&type=signup'),{recovery:null,social:null,resumesCheckout:true});
 assert.deepEqual(read('https://bestellen.koefteman.de/?account=1'),{recovery:null,social:null,resumesCheckout:false});
});
