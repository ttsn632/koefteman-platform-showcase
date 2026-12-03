// Forgotten password in the admin: the forgot form and the /passwort-neu page render their states, the login
// offers it, and a recovery link opens the new-password page first.
// The shared logic is tested in packages/database/tests/password-recovery.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(new URL('../package.json',import.meta.url));
const src=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8');
const dir=mkdtempSync(join(tmpdir(),'admin-password-recovery-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
// The workspace package's modules land next to the app's under their own names (their relative imports keep working).
const integrationsRoot=new URL('../../../packages/integrations/',import.meta.url);
const integrations=JSON.parse(readFileSync(new URL('package.json',integrationsRoot),'utf8')).exports;
const transpile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 .replace(/from ["'](?:\.\.\/)+supabase\/functions\/_shared\/customer-mail["']/g,()=>`from '${pathToFileURL(join(dir,'customerMailShared.mjs')).href}'`)
 .replace(/from ["'](\.\.?\/[A-Za-z/]+)["']/g,"from '$1.mjs'")
 .replace(/from ["']@koefteman\/database\/password-recovery["']/g,"from './passwordRecoveryShared.mjs'")
 .replace(/from ["']@koefteman\/database\/auth-errors["']/g,"from './authErrorsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/vat["']/g,"from './ordersVatShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/([a-z-]+)["']/g,"from './orders/$1.mjs'")
 .replace(/from ["']@koefteman\/branding\/icons["']/g,"from './brandingIcons.mjs'")
 .replace(/from ["']@koefteman\/database\/product-labels["']/g,"from './productLabelsShared.mjs'")
 .replace(/from ["']@koefteman\/documents\/language["']/g,"from './documentsLanguage.mjs'")
 .replace(/from ["']@koefteman\/integrations\/([a-z-]+)["']/g,(_,name)=>`from './${integrations[`./${name}`].replace(/^\.\/src\/|\.ts$/g,'')}.mjs'`)
 .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
 .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
 .replace(/from ["']react-dom["']/g,`from '${pathToFileURL(require.resolve('react-dom')).href}'`)
 .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
for(const file of readdirSync(new URL('../src/',import.meta.url),{recursive:true}).filter(f=>/\.tsx?$/.test(f)&&!['main.tsx','worker.ts'].includes(f))){
 mkdirSync(dirname(join(dir,file)),{recursive:true});writeFileSync(join(dir,file.replace(/\.tsx?$/,'.mjs')),transpile(src(file)))}
writeFileSync(join(dir,'customerMailShared.mjs'),transpile(readFileSync(new URL('../../../supabase/functions/_shared/customer-mail.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'passwordRecoveryShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/passwordRecovery.ts',import.meta.url),'utf8')));
for(const path of Object.values(integrations))writeFileSync(join(dir,path.replace(/^\.\/src\//,'').replace(/\.ts$/,'.mjs')),transpile(readFileSync(new URL(path,integrationsRoot),'utf8')));
writeFileSync(join(dir,'documentsLanguage.mjs'),transpile(readFileSync(new URL('../../../packages/documents/src/language.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'productLabelsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/productLabels.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'authErrorsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/authErrors.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersVatShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/vat.ts',import.meta.url),'utf8')));
mkdirSync(join(dir,'orders'),{recursive:true});
for(const name of ['menus','options','receipt','vat','coming-soon'])writeFileSync(join(dir,'orders',`${name}.mjs`),transpile(readFileSync(new URL(`../../../packages/orders/src/${name}.ts`,import.meta.url),'utf8')));
writeFileSync(join(dir,'brandingIcons.mjs'),transpile(readFileSync(new URL('../../../packages/branding/src/icons.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'platformIcons.mjs'),transpile(readFileSync(new URL('../../../packages/branding/src/platformIcons.ts',import.meta.url),'utf8')));
// Stand-in for the entry module: the client and the recovery state main.tsx reads from the URL at boot.
writeFileSync(join(dir,'main.mjs'),"export const supabase={auth:{}};export let initialRecovery=null;export function setRecovery(value){initialRecovery=value}");
const load=name=>import(pathToFileURL(join(dir,name)).href);
const {ForgotPasswordForm,PasswordRecoveryPage}=await load('PasswordRecovery.mjs');
const {RECOVERY_TEXTS}=await load('passwordRecoveryShared.mjs');
const {setRecovery}=await load('main.mjs');
const {default:App}=await load('App.mjs');
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const auth={};
const noop=()=>{};

test('forgot form: e-mail and "Link senden", a fixed address is read-only',()=>{
 const html=renderToStaticMarkup(h(ForgotPasswordForm,{auth,initialEmail:'owner@example.de',backLabel:'Zurück zur Anmeldung',onBack:noop}));
 assert.match(html,/<label for="forgot-email">E-Mail<\/label><input id="forgot-email" type="email" required="" autoComplete="email" value="owner@example.de"\/>/);
 assert.match(html,/<button>Link senden<\/button>/);
 assert.match(html,/Zurück zur Anmeldung/);
 const fixed=renderToStaticMarkup(h(ForgotPasswordForm,{auth,initialEmail:'koch@example.de',fixedEmail:true,backLabel:'Zurück zur Einladung',onBack:noop}));
 assert.match(fixed,/readOnly="" value="koch@example.de"/);
});

test('/passwort-neu: new password twice for a session or token, a new link for an expired or missing one',()=>{
 for(const recovery of [{kind:'session'},{kind:'token',tokenHash:'abc'}]){
  const html=renderToStaticMarkup(h(PasswordRecoveryPage,{auth,recovery,onDone:noop,onClose:noop}));
  assert.match(html,/<h1>Neues Passwort festlegen\.<\/h1>/);
  assert.equal(html.match(/type="password" required="" minLength="8" maxLength="72" autoComplete="new-password"/g)?.length,2);
  assert.match(html,/Passwort speichern/);
 }
 const expired=renderToStaticMarkup(h(PasswordRecoveryPage,{auth,recovery:{kind:'expired'},onDone:noop,onClose:noop}));
 assert.match(expired,/<h1>Link ungültig\.<\/h1>/);
 assert.ok(expired.includes(RECOVERY_TEXTS.expired));
 assert.match(expired,/Link senden/);
 assert.doesNotMatch(expired,/type="password"/);
});

test('the admin login offers "Passwort vergessen?"; a recovery link opens /passwort-neu before the login or an invitation',()=>{
 const storage={getItem:()=>null,setItem:noop,removeItem:noop};
 Object.assign(globalThis,{localStorage:storage,sessionStorage:storage,history:{replaceState:noop},location:{hash:'',pathname:'/',search:''},document:{title:'Admin'}});
 setRecovery(null);
 const login=renderToStaticMarkup(h(App));
 assert.match(login,/<h1>Willkommen zurück\.<\/h1>/);
 assert.match(login,/<button type="button" class="text-link">Passwort vergessen\?<\/button>/);
 // No self sign-up: access comes only through an invitation.
 assert.match(login,/Zugang nur per Einladung: öffne den Link aus deiner Einladungs-E-Mail\./);
 assert.doesNotMatch(login,/Konto erstellen|Noch kein Konto/);
 // Opened from the recovery mail, even with a pending invitation link in the same tab.
 globalThis.location={hash:'#invite='+'a'.repeat(64),pathname:'/passwort-neu',search:''};
 setRecovery({kind:'session'});
 const recovery=renderToStaticMarkup(h(App));
 assert.match(recovery,/<h1>Neues Passwort festlegen\.<\/h1>/);
 assert.doesNotMatch(recovery,/Willkommen zurück|Einladung/);
});
