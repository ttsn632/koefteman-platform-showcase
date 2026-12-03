// Admin design system: the theme (the admin light and dark with a choice per user, the kitchen host always light),
// operating density, order age, navigation groups and sidebar modes (pure models), plus guards on the stylesheets:
// every colour is a token, dark only in the admin's theme, the tokens meet WCAG AA for text in light and dark and font
// sizes come from the type scale (no browser, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {loadModule} from './load-module.mjs';

const {JSDOM}=createRequire(import.meta.url)('jsdom');

const src=file=>readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8');
const load=async file=>{const js=ts.transpileModule(src(file),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))};
const theme=await load('themeModel.ts');
const display=await loadModule('../src/orderDisplay.ts');
const sidebar=await loadModule('../src/sidebarModel.ts');
const roles=await load('roleModel.ts');
const lightTheme=await loadModule('../src/useTheme.ts');

// The kitchen host stays light (applyLightTheme); the admin shows System, Hell or Dunkel, saved per user.
const fakePage=(initial={})=>{const meta={content:'#0b0b0f',setAttribute(k,v){this[k]=v}};
 return {meta,doc:{documentElement:{dataset:{...initial},style:{}},querySelector:q=>q==='meta[name="theme-color"]'?meta:null}}};
const removing=(initial={})=>{const data={...initial};return{data,removeItem:k=>{delete data[k]},getItem:k=>k in data?data[k]:null,setItem:(k,v)=>{data[k]=String(v)}}};

test('theme: the kitchen host is always light, whatever a browser saved earlier; the former per-device choice is removed',()=>{
 for(const saved of ['dark','system','light',undefined]){
  const {doc,meta}=fakePage({theme:'dark'});const storage=removing(saved?{[theme.legacyThemeKey]:saved,other:'x'}:{other:'x'});
  lightTheme.applyLightTheme(doc,()=>storage);
  assert.equal(doc.documentElement.dataset.theme,undefined,`${saved}: no data-theme`);
  assert.equal(doc.documentElement.style.colorScheme,'only light',`${saved}: color-scheme only light`);
  assert.equal(meta.content,'#ffffff',`${saved}: a white browser bar`);
  assert.deepEqual(storage.data,{other:'x'},`${saved}: only the former key is removed`);
 }
 assert.equal(theme.legacyThemeKey,'koefteman-admin-theme');
});

test('theme: only the admin page takes the admin theme; the kitchen host and the Usta app stay light with a white browser bar',()=>{
 const storage=removing({'koefteman-admin-theme-last':'dark'});
 for(const app of ['kitchen','usta']){
  const {doc,meta}=fakePage({app});doc.documentElement.style.colorScheme='only light';
  lightTheme.applyPageTheme(doc,()=>storage);
  assert.equal(doc.documentElement.dataset.theme,undefined,`${app}: no data-theme`);
  assert.equal(doc.documentElement.style.colorScheme,'only light',`${app}: only light`);
  assert.equal(meta.content,'#ffffff',`${app}: a white browser bar`);
 }
 const admin=fakePage({app:'admin'});
 lightTheme.applyPageTheme(admin.doc,()=>storage);
 assert.equal(admin.doc.documentElement.dataset.theme,'dark','the admin starts with the last choice');
 assert.equal(admin.doc.documentElement.style.colorScheme,'');
 assert.equal(admin.meta.content,theme.THEME_COLORS.dark);
});

test('theme: storage that is missing or throws never stops a theme',()=>{
 for(const storage of [()=>null,()=>{throw new Error('SecurityError')},()=>({removeItem(){throw new Error('SecurityError')},getItem(){throw new Error('SecurityError')}})]){
  const {doc,meta}=fakePage({theme:'dark'});
  assert.doesNotThrow(()=>lightTheme.applyLightTheme(doc,storage));
  assert.equal(doc.documentElement.dataset.theme,undefined);assert.equal(meta.content,'#ffffff');
  const admin=fakePage({theme:'dark'});
  assert.doesNotThrow(()=>lightTheme.applyStartTheme(admin.doc,storage));
  assert.equal(admin.doc.documentElement.dataset.theme,undefined,'System without a saved choice');
 }
 assert.doesNotThrow(()=>theme.clearSavedTheme(null));
 const broken={getItem(){throw new Error('x')},setItem(){throw new Error('x')}};
 assert.equal(theme.savedThemeChoice(broken,'a@b.de'),'system');
 assert.doesNotThrow(()=>theme.saveThemeChoice(broken,'a@b.de','dark'));
 assert.equal(theme.savedThemeChoice(null,null),'system');
});

test('theme (admin): System, Hell or Dunkel, saved per user (by e-mail), the last choice before sign-in',()=>{
 assert.deepEqual(theme.THEME_CHOICES.map(c=>[c.value,c.label]),[['system','System'],['light','Hell'],['dark','Dunkel']]);
 const storage=removing();
 assert.equal(theme.savedThemeChoice(storage,'Deniz.Kaya@koefteman.example'),'system','nothing saved: System');
 theme.saveThemeChoice(storage,'Deniz.Kaya@koefteman.example','dark');
 assert.equal(theme.savedThemeChoice(storage,'deniz.kaya@koefteman.example'),'dark','the same person, any case');
 assert.equal(theme.savedThemeChoice(storage,'emre@koefteman.example'),'system','another person keeps their own');
 assert.equal(theme.savedThemeChoice(storage,null),'dark','before sign-in: the last choice in this browser');
 assert.equal(storage.data['koefteman-admin-theme:deniz.kaya@koefteman.example'],'dark');
 assert.ok(!(theme.legacyThemeKey in storage.data),'never the former per-device key');
 storage.data['koefteman-admin-theme:x@y.de']='purple';
 assert.equal(theme.savedThemeChoice(storage,'x@y.de'),'system','an unknown value is System');
 assert.equal(theme.resolveTheme('system',true),'dark');assert.equal(theme.resolveTheme('system',false),'light');
 assert.equal(theme.resolveTheme('light',true),'light');assert.equal(theme.resolveTheme('dark',false),'dark');
 assert.equal(theme.themeAttribute('system'),undefined);assert.equal(theme.themeAttribute('dark'),'dark');assert.equal(theme.themeAttribute('light'),'light');
 for(const [choice,dark,attr,color] of [['system',false,undefined,'#f6f5f2'],['system',true,undefined,'#0e0e11'],['light',true,'light','#f6f5f2'],['dark',false,'dark','#0e0e11']]){
  const {doc,meta}=fakePage({theme:'other'});doc.documentElement.style.colorScheme='only light';
  lightTheme.applyAdminTheme(choice,doc,dark);
  assert.equal(doc.documentElement.dataset.theme,attr,`${choice}/${dark}`);
  assert.equal(doc.documentElement.style.colorScheme,'',`${choice}: the stylesheet decides the color-scheme`);
  assert.equal(meta.content,color,`${choice}/${dark}: browser bar`);
 }
});

test('theme: the admin page declares light and dark, the kitchen host light only with a white browser bar',()=>{
 const page=file=>new JSDOM(readFileSync(new URL(`../${file}`,import.meta.url),'utf8')).window.document;
 const metas=(document,name)=>[...document.head.querySelectorAll('meta')].filter(m=>m.name===name).map(m=>m.content.trim().split(/\s+/).join(' ').toLowerCase());
 const admin=page('index.html');
 assert.equal(admin.documentElement.dataset.app,'admin','the admin theme applies to the admin page only');
 assert.deepEqual(metas(admin,'color-scheme'),['light dark']);
 assert.deepEqual(metas(admin,'theme-color'),[theme.THEME_COLORS.light]);
 const kitchen=page('kueche.html');
 assert.equal(kitchen.documentElement.dataset.app,'kitchen');
 assert.deepEqual(metas(kitchen,'color-scheme'),['only light']);
 assert.deepEqual(metas(kitchen,'theme-color'),['#ffffff']);
 for(const file of ['kiosk.html','kundendisplay.html'])assert.notEqual(page(file).documentElement.dataset.app,'admin',file);
});

test('density: the operating mode is on for the kitchen, delivery and Theke boards and for the kitchen and driver roles',()=>{
 for(const view of ['kitchen','delivery','theke'])for(const role of [...roles.ROLES,null])assert.equal(theme.densityFor(view,role),'betrieb',`${view}/${role}`);
 for(const view of ['overview','orders'])for(const role of ['kitchen','driver'])assert.equal(theme.densityFor(view,role),'betrieb',`${view}/${role}`);
 for(const view of ['overview','orders','products','settings'])for(const role of ['owner','admin','staff'])assert.equal(theme.densityFor(view,role),'standard',`${view}/${role}`);
});

test('density: the sidebar follows the role only, so the boards do not enlarge it',()=>{
 for(const role of ['owner','admin','staff',null])assert.equal(theme.navDensityFor(role),'standard',String(role));
 for(const role of ['kitchen','driver'])assert.equal(theme.navDensityFor(role),'betrieb',role);
});

test('order age: minutes since the order came in, late (red) from 20 minutes on while the order is open',()=>{
 const now=Date.parse('2026-10-20T12:00:00Z');const ago=min=>new Date(now-min*60000).toISOString();
 assert.deepEqual(display.orderAge(ago(0),now,true),{minutes:0,label:'0 Min.',late:false});
 assert.deepEqual(display.orderAge(ago(19.9),now,true),{minutes:19,label:'19 Min.',late:false});
 assert.deepEqual(display.orderAge(ago(20),now,true),{minutes:20,label:'20 Min.',late:true});
 assert.deepEqual(display.orderAge(ago(75),now,true),{minutes:75,label:'1 Std. 15 Min.',late:true});
 // A delivered, picked-up or cancelled order is no longer waiting.
 assert.deepEqual(display.orderAge(ago(120),now,false),{minutes:120,label:'2 Std. 0 Min.',late:false});
 // A clock that runs behind the server never shows a negative age.
 assert.equal(display.orderAge(ago(-3),now,true).minutes,0);
 assert.equal(display.LATE_ORDER_MINUTES,20);
});

test('delivery lanes: Abholbereit, Unterwegs and Geliefert',()=>{
 assert.deepEqual(display.DELIVERY_LANES.map(l=>[l.value,l.label]),[['ready','Abholbereit'],['picked_up','Unterwegs'],['delivered','Geliefert']]);
});

test('ops boards: kitchen and delivery hide cancelled (online Storno and Theke cancel_counter_order_v1)',()=>{
 const row=(over={})=>({status:'confirmed',order_type:'pickup',...over});
 for(const status of ['confirmed','in_preparation','ready'])assert.equal(display.showsOnOpsBoard('kitchen',row({status})),true,status);
 for(const status of ['picked_up','delivered','cancelled'])assert.equal(display.showsOnOpsBoard('kitchen',row({status})),false,status);
 assert.equal(display.showsOnOpsBoard('delivery',row({order_type:'delivery',status:'ready'})),true);
 assert.equal(display.showsOnOpsBoard('delivery',row({order_type:'delivery',status:'picked_up'})),true);
 assert.equal(display.showsOnOpsBoard('delivery',row({order_type:'delivery',status:'delivered'})),true);
 assert.equal(display.showsOnOpsBoard('delivery',row({order_type:'delivery',status:'cancelled'})),false);
 assert.equal(display.showsOnOpsBoard('delivery',row({order_type:'pickup',status:'ready'})),false);
});

test('kitchen board: "Neu" holds accepted orders and the ones nobody has accepted yet, so the kitchen sees what the alarm rings for',()=>{
 assert.deepEqual(display.KITCHEN_LANES.map(l=>[l.title,[...l.statuses]]),[['Neu',['confirmed','new']],['In Zubereitung',['in_preparation']],['Fertig',['ready']]]);
 const row=(over={})=>({status:'confirmed',order_type:'pickup',payment_method:'cash',payment_status:'pending',...over});
 assert.equal(display.showsOnOpsBoard('kitchen',row({status:'new',payment_method:'cash',payment_status:'pending'})),true);
 assert.equal(display.showsOnOpsBoard('kitchen',row({status:'new',payment_method:'stripe',payment_status:'pending'})),false);
 assert.equal(display.showsOnOpsBoard('kitchen',row({status:'new',payment_method:'stripe',payment_status:'paid'})),true);
 for(const status of ['confirmed','in_preparation','ready'])assert.equal(display.showsOnOpsBoard('kitchen',row({status})),true,status);
 for(const status of ['picked_up','delivered','cancelled'])assert.equal(display.showsOnOpsBoard('kitchen',row({status})),false,status);
 assert.equal(roles.canAcceptOrders('kitchen'),true);
});

test('views: every view of a role can be restored after a reload, including Kunden, Newsletter, Treueprogramm and Agenten',()=>{
 for(const role of roles.ROLES)for(const view of roles.viewsForRole(role))assert.equal(roles.isView(view),true,`${role}/${view}`);
 for(const view of ['customers','newsletter','loyalty','agents'])assert.ok(roles.ALL_VIEWS.includes(view),view);
 for(const value of ['palette','',null,undefined,42])assert.equal(roles.isView(value),false,String(value));
 // Treueprogramm and Agenten are for owners and admins only.
 for(const role of roles.ROLES)for(const view of ['loyalty','agents'])assert.equal(roles.viewsForRole(role).includes(view),roles.isManager(role),`${role}/${view}`);
});

test('ops boards: realtime cancel merge drops the order from kitchen and delivery without a full reload',()=>{
 const a={id:'a',status:'confirmed',order_type:'pickup',order_items:[{id:'i1'}],discounts:[]};
 const b={id:'b',status:'ready',order_type:'delivery',order_items:[{id:'i2'}],discounts:[]};
 const after=display.mergeLiveOrderRow([a,b],{eventType:'UPDATE',new:{id:'a',status:'cancelled',order_type:'pickup'}});
 assert.equal(after[0].status,'cancelled');
 assert.deepEqual(after[0].order_items,[{id:'i1'}],'items kept from the bare realtime row');
 assert.deepEqual(after.filter(o=>display.showsOnOpsBoard('kitchen',o)).map(o=>o.id),['b']);
 const deliveryGone=display.mergeLiveOrderRow([b],{eventType:'UPDATE',new:{id:'b',status:'cancelled',order_type:'delivery'}});
 assert.deepEqual(deliveryGone.filter(o=>display.showsOnOpsBoard('delivery',o)),[]);
 // Unknown INSERT must not prepend a bare orders row (no order_items) — boards map items and would throw.
 const known=[a,b];
 const insertUnknown=display.mergeLiveOrderRow(known,{eventType:'INSERT',new:{id:'c',status:'confirmed',order_type:'pickup'}});
 assert.strictEqual(insertUnknown,known);
 assert.deepEqual(display.mergeLiveOrderRow(known,{eventType:'DELETE',old:{id:'a'}}).map(o=>o.id),['b']);
});

test('navigation (redesign stage 1): views of the role in "Betrieb" (no visible heading), "Büro", "Wachstum" and "System", empty groups left out',()=>{
 assert.deepEqual(sidebar.navGroups(roles.viewsForRole('owner')),[
  {label:'Betrieb',views:['overview','chef','orders','theke','kiosks','menuBoards','kitchen','timeClock','delivery','products','ingredients']},
  {label:'Büro',views:['mail','documents','staff','haccp','legal']},
  {label:'Wachstum',views:['promotions','statistics','customers','newsletter','loyalty','referrals','upselling','banners','adAssets','flyers','fraud']},
  {label:'System',views:['agents','integrations','notifications','team','settings']}]);
 assert.equal(sidebar.UNTITLED_NAV_GROUP,'Betrieb');
 assert.deepEqual(sidebar.navGroups(roles.viewsForRole('cashier',{linked:true,open:true})).map(g=>g.label),['Betrieb','Persönlich'],'Mein Personalbogen only with a linked record');
 assert.deepEqual(sidebar.navGroups(roles.viewsForRole('driver')),[{label:'Betrieb',views:['overview','delivery']}]);
 // Marketing and the customers stay for owners and admins: "Wachstum" never shows for the other roles.
 for(const role of ['staff','cashier','kitchen','driver'])assert.ok(!sidebar.navGroups(roles.viewsForRole(role)).some(g=>g.label==='Wachstum'),`Wachstum is for owners and admins (${role})`);
 for(const role of roles.ROLES){const grouped=sidebar.navGroups(roles.viewsForRole(role)).flatMap(g=>g.views);
  assert.deepEqual([...grouped].sort(),[...roles.viewsForRole(role)].sort(),role)}
});

test('groups: every view has its group ("Büro" for Belege, "Wachstum" for Treueprogramm)',()=>{
 assert.equal(sidebar.navGroupOf('products'),'Betrieb');
 assert.equal(sidebar.navGroupOf('documents'),'Büro');
 assert.equal(sidebar.navGroupOf('loyalty'),'Wachstum');
 assert.equal(sidebar.navGroupOf('agents'),'System');
 assert.equal(sidebar.navGroupOf('overview'),'Betrieb');
 for(const view of roles.ALL_VIEWS)assert.ok(sidebar.navGroupOf(view),`${view} has a group`);
});

test('sidebar: wide screens use the saved choice (kitchen and Theke start as a rail), narrower screens keep the rail and open it as an overlay',()=>{
 assert.equal(sidebar.sidebarMode('orders',false,false,true),'expanded');
 assert.equal(sidebar.sidebarMode('orders',true,false,true),'rail');
 assert.equal(sidebar.sidebarMode('kitchen',false,false,true),'rail');
 assert.equal(sidebar.sidebarMode('kitchen',false,true,true),'expanded');
 assert.equal(sidebar.sidebarMode('theke',false,false,true),'rail');
 assert.equal(sidebar.sidebarMode('theke',false,true,true),'expanded');
 for(const view of ['orders','kitchen','theke','settings']){
  assert.equal(sidebar.sidebarMode(view,false,false,false),'rail',view);
  assert.equal(sidebar.sidebarMode(view,true,true,false),'overlay',view)}
});

// Stylesheets, read as declarations: each one with its property, its value and the rules around it
// (e.g. ['@media (prefers-color-scheme: dark)', ':root']).
const parseCss=css=>{
 const decls=[];const context=[];let buffer='';let quote=null;
 const flush=()=>{const i=buffer.indexOf(':');if(buffer.trim()&&i>0)decls.push({context:[...context],prop:buffer.slice(0,i).trim(),value:buffer.slice(i+1).trim()});buffer=''};
 for(const ch of css.replace(/\/\*[\s\S]*?\*\//g,'')){
  if(quote){buffer+=ch;if(ch===quote)quote=null}
  else if(ch==='"'||ch==="'"){buffer+=ch;quote=ch}
  else if(ch==='{'){context.push(buffer.trim().replace(/\s+/g,' '));buffer=''}
  else if(ch==='}'){flush();context.pop()}
  else if(ch===';')flush();
  else buffer+=ch;
 }
 assert.equal(context.length,0,'unbalanced braces');
 return decls;
};
const cssFiles=[...readdirSync(new URL('../src/',import.meta.url),{recursive:true})].filter(f=>f.endsWith('.css'));
const declarations=cssFiles.flatMap(file=>parseCss(src(file)).map(d=>({...d,file})));
const block=(...context)=>{const found=declarations.filter(d=>d.file.endsWith('tokens.css')&&d.context.join(' | ')===context.join(' | '));
 assert.ok(found.length,context.join(' | '));return Object.fromEntries(found.map(d=>[d.prop,d.value]))};
const light=block(':root');
// The admin's theme (admin-tokens.css, redesign stage 1) over the base tokens: light, and dark by system or choice.
const ADMIN=":root[data-app='admin']";
const adminLight={...light,...block(ADMIN)};
const adminDarkSystem=block('@media screen and (prefers-color-scheme: dark)',`${ADMIN}:not([data-theme='light'])`);
const adminDark={...adminLight,...block('@media screen',`${ADMIN}[data-theme='dark']`)};

test('stylesheets: the declaration reader keeps nesting, strings and the last declaration without semicolon',()=>{
 assert.deepEqual(parseCss(`/* a; b */ @media(max-width:640px){.a:hover{color:var(--x);content:'{;}'} .b{gap:0}}`),[
  {context:['@media(max-width:640px)','.a:hover'],prop:'color',value:'var(--x)'},
  {context:['@media(max-width:640px)','.a:hover'],prop:'content',value:"'{;}'"},
  {context:['@media(max-width:640px)','.b'],prop:'gap',value:'0'}]);
});

test('tokens: the base (kitchen, kiosk, customer display) is light only; dark exists only in the admin theme',()=>{
 assert.equal(light['color-scheme'],'only light');
 assert.equal(adminLight['color-scheme'],'light dark');
 assert.equal(block(`${ADMIN}[data-theme='light']`)['color-scheme'],'light');
 assert.equal(adminDark['color-scheme'],'dark');
 for(const d of declarations.filter(d=>d.prop==='color-scheme'))assert.ok(d.context.join(' ')===':root'||d.file==='ui/admin-tokens.css',`${d.file}: ${d.context.join(' ')}`);
 for(const d of declarations.filter(d=>/prefers-color-scheme|data-theme/.test(d.context.join(' '))))
  assert.ok(d.file==='ui/admin-tokens.css'&&d.context.at(-1).startsWith(ADMIN),`${d.file}: ${d.context.join(' ')}`);
 assert.deepEqual(adminDarkSystem,block('@media screen',`${ADMIN}[data-theme='dark']`),'dark by system and dark by choice are the same values');
 for(const d of declarations.filter(d=>d.file==='ui/admin-tokens.css'&&/prefers-color-scheme|data-theme='dark'/.test(d.context.join(' '))))
  assert.match(d.context[0],/^@media screen\b/,`print always takes the light values: ${d.context.join(' ')}`);
 assert.equal(adminDark['--color-sample-light-panel'],adminDark['--color-panel']);
 for(const k of ['--color-logo-plate','--color-logo-plate-dark','--color-sample-dark-panel','--color-sample-dark-text'])assert.ok(!(k in light),`${k} is gone`);
 assert.equal(light['--color-sample-light-panel'],light['--color-panel']);
 assert.equal(light['--color-sample-light-text'],light['--color-text']);
});

test('tokens: every colour of the admin is a token; no hex, rgb() or hsl() value outside tokens.css',()=>{
 const outside=declarations.filter(d=>!d.file.endsWith('tokens.css'));
 assert.ok(outside.length>100);
 for(const {file,prop,value} of outside){
  const where=`${file}: ${prop}: ${value}`;
  assert.doesNotMatch(value,/#[0-9a-fA-F]{3,8}\b/,where);
  assert.doesNotMatch(value,/\b(rgba?|hsla?)\(/,where);
  assert.doesNotMatch(value,/(^|[\s,])(white|black)([\s,]|$)/,where);
 }
});

test('theme: the browser bar takes the page colour of the theme shown (admin), white on the kitchen host',()=>{
 assert.equal(theme.THEME_COLORS.light,adminLight['--color-surface']);
 assert.equal(theme.THEME_COLORS.dark,adminDark['--color-surface']);
 assert.equal(theme.KITCHEN_THEME_COLOR,light['--color-panel']);
});

test('admin theme (stage 1): off-white page, white cards, ink primary, Geist and a serif for page titles, 8 px grid',()=>{
 assert.equal(adminLight['--color-surface'],'#f6f5f2');
 assert.equal(adminLight['--color-panel'],'#ffffff');
 assert.equal(adminLight['--color-primary'],adminLight['--color-text'],'black primary buttons');
 assert.match(adminLight['--font-sans'],/^'Geist Variable'/);
 assert.match(adminLight['--font-display'],/^'Instrument Serif'/);
 assert.equal(adminLight['--font-weight-regular'],'500','strong clear type instead of thin');
 assert.deepEqual(['ui','body','page','hero'].map(r=>pair(adminLight[`--t-${r}`])),[[14,20],[15,24],[40,44],[48,52]]);
 assert.deepEqual(['sm','md','lg'].map(r=>px(adminLight[`--radius-${r}`])),[8,12,16]);
 assert.equal(adminLight['--radius-button'],'var(--radius-pill)');
 for(const k of ['sidebar-width','topbar-height','page-max'])assert.equal(px(adminLight[`--${k}`])%8,0,k);
 assert.notEqual(adminLight['--glow'],'none','a soft gradient as the accent');
 // The base keeps today's look for the kitchen, kiosk and customer display.
 assert.equal(light['--glow'],'none');assert.equal(light['--font-display'],'var(--font-sans)');assert.equal(light['--radius-button'],'var(--radius-sm)');
 assert.equal(light['--font-weight-page'],'var(--font-weight-semibold)');
 assert.deepEqual([light['--t-page'],light['--tr-page']],['var(--t-h1)','var(--tr-h1)'],'the base page heading is the h1 of its density');
 assert.deepEqual([density['--t-page'],density['--tr-page']],['var(--t-h1)','var(--tr-h1)'],'also in the operating density (kitchen host)');
 assert.equal(block(`${ADMIN} [data-density='betrieb']`)['--t-page'],adminLight['--t-page'],'the admin serif heading keeps its size there');
});

const density=block("[data-density='betrieb']");
const betrieb={...light,...density};
const px=value=>{const m=/^(\d+(?:\.\d+)?)px$/.exec(value);assert.ok(m,`${value} is not a px value`);return Number(m[1])};
const pair=value=>{const m=/^(\d+)px\/(\d+)px$/.exec(value);assert.ok(m,`${value} is not a size/line-height pair`);return [Number(m[1]),Number(m[2])]};
const ROLES=['micro','caption','ui','body','section','title','h1','kpi','display'];
// Former size names, kept as aliases of the roles so older rules keep working.
const ALIASES={'--font-size-micro':'micro','--font-size-sm':'caption','--font-size-md':'ui','--font-size-body':'body','--font-size-lg':'title','--font-size-xl':'h1','--font-size-2xl':'kpi','--font-size-display':'display'};

test('type scale "Klar 2": 13 px UI base, the roles as size/line-height pairs, the former sizes as aliases',()=>{
 assert.deepEqual(Object.fromEntries(ROLES.map(r=>[r,pair(light[`--t-${r}`])])),
  {micro:[11,16],caption:[12,16],ui:[13,20],body:[14,22],section:[14,20],title:[16,24],h1:[20,28],kpi:[24,32],display:[28,36]});
 for(const r of ROLES)assert.match(light[`--tr-${r}`],/^-?\d*\.?\d+em$/,`--tr-${r}`);
 const sizes=Object.keys(light).filter(k=>k.startsWith('--font-size-'));
 assert.deepEqual(sizes.sort(),Object.keys(ALIASES).sort());
 for(const [name,values] of [['standard',light],['betrieb',betrieb]])
  for(const [alias,role] of Object.entries(ALIASES))assert.equal(px(values[alias]),pair(values[`--t-${role}`])[0],`${name}: ${alias} = --t-${role}`);
 // The operating mode: UI 16/24, caption 14/20, title 20/28, h1 24/32, key figure 32/40.
 assert.deepEqual(['ui','caption','title','h1','kpi'].map(r=>pair(betrieb[`--t-${r}`])),[[16,24],[14,20],[20,28],[24,32],[32,40]]);
});

test('type scale: font sizes in the stylesheets come from the tokens (no px or rem; em only relative to the parent)',()=>{
 for(const file of cssFiles.filter(f=>!f.endsWith('tokens.css')))for(const {prop,value} of declarations.filter(d=>d.file===file)){
  if(prop==='font-size')assert.ok(/^var\(--font-size-(micro|sm|md|body|lg|xl|2xl|display)\)$/.test(value)||/^\d*\.?\d+(?<!r)em$/.test(value),`${file}: font-size ${value}`);
  if(prop==='font')assert.ok(value==='inherit'||/var\(--t-(micro|caption|ui|body|section|title|h1|kpi|display|page|hero)\)/.test(value),`${file}: font ${value}`);
 }
});

test('weights: only 400, 500 and 600 outside the operating mode, no capitals',()=>{
 const weights=Object.keys(light).filter(k=>k.startsWith('--font-weight-'));
 assert.deepEqual(weights.sort(),['--font-weight-bold','--font-weight-medium','--font-weight-page','--font-weight-regular','--font-weight-semibold']);
 for(const k of weights)assert.ok(['400','500','600','var(--font-weight-semibold)'].includes(light[k]),`${k}: ${light[k]}`);
 for(const k of weights)assert.ok(['400','500','600','var(--font-weight-semibold)'].includes(adminLight[k]),`admin ${k}: ${adminLight[k]}`);
 for(const k of Object.keys(density).filter(k=>k.startsWith('--font-weight-')))assert.equal(k,'--font-weight-bold','only the emphasis is heavier in the operating mode');
 assert.equal(density['--font-weight-bold'],'700');
 const used=[];
 for(const {file,prop,value} of declarations.filter(d=>!d.file.endsWith('tokens.css'))){
  const where=`${file}: ${prop}: ${value}`;
  if(prop==='font-weight')used.push([where,value]);
  if(prop==='font'&&value!=='inherit'){const first=value.split(/\s+/)[0];used.push([where,first.startsWith('var(--t-')?'400':first])}
  // The customer's kiosk (kiosk.css) has the shop's capital headlines (owner 02.12.2026, the approved kiosk preview).
  assert.ok(!(prop==='text-transform'&&value==='uppercase')||file==='kiosk.css',where);
 }
 assert.ok(used.length>100);
 for(const [where,weight] of used)assert.ok(/^var\(--font-weight-(regular|medium|semibold|bold|page)\)$/.test(weight)||['400','500','600','inherit'].includes(weight),where);
});

test('shape, controls, motion and layout tokens',()=>{
 assert.deepEqual(['xs','sm','md','lg'].map(r=>px(light[`--radius-${r}`])),[4,6,8,12]);
 assert.deepEqual(['control-height-sm','control-height','control-height-lg','row-height','nav-item-height'].map(k=>px(light[`--${k}`])),[28,32,36,40,30]);
 const coarse=block('@media (pointer: coarse)',':root');
 assert.deepEqual(['control-height-sm','control-height','control-height-lg','row-height','nav-item-height','chip-height'].map(k=>px(coarse[`--${k}`])),[36,40,44,48,40,40]);
 assert.deepEqual(['control-height-sm','control-height','control-height-lg','row-height'].map(k=>px(density[`--${k}`])),[40,48,56,56]);
 assert.deepEqual(['d-1','d-2','d-3'].map(k=>light[`--${k}`]),['120ms','160ms','220ms']);
 assert.equal(light['--ease-out'],'cubic-bezier(0.2, 0.8, 0.2, 1)');
 const reduced=block('@media (prefers-reduced-motion: reduce)',':root');
 for(const k of ['--d-1','--d-2','--d-3'])assert.ok(parseInt(reduced[k])<=100,k);
 assert.deepEqual(['sidebar-width','rail-width','topbar-height','agent-width','page-max'].map(k=>px(light[`--${k}`])),[240,56,48,384,1120]);
});

test('every custom property an admin stylesheet reads is defined',()=>{
 const defined=new Set(declarations.filter(d=>d.prop.startsWith('--')).map(d=>d.prop));
 for(const {file,prop,value} of declarations)for(const [,name] of value.matchAll(/var\((--[\w-]+)/g))
  assert.ok(defined.has(name)||value.includes(`var(${name},`),`${file}: ${prop}: ${value} reads undefined ${name}`);
});

test('v2 colours: one white surface, brand indigo and logo red, grey fills only with a meaning',()=>{
 for(const [name,values] of [['hell',light]]){
  assert.equal(values['--color-surface'],values['--color-panel'],`${name}: surface = panel`);
  assert.equal(values['--color-lane'],values['--color-panel'],`${name}: board lanes are white`);
  assert.equal(values['--color-alarm'],'#d92423',`${name}: alarm in the logo red`);
  assert.equal(values['--color-status-new-bg'],'#d92423',`${name}: "Neu" in the logo red`);
  assert.equal(values['--color-status-done-bg'],values['--color-panel'],`${name}: "Erledigt" outlined`);
  assert.equal(values['--color-status-cancelled-bg'],values['--color-panel'],`${name}: "Storniert" outlined`);
 }
 assert.equal(light['--color-surface'],'#ffffff');
 assert.equal(light['--color-brand'],'#443284');
 assert.equal(light['--color-brand-red'],'#d92423');
 for(const k of ['--color-primary','--color-accent','--color-accent-text','--color-status-confirmed'])assert.equal(light[k],light['--color-brand'],k);
 // "Neu" is solid red: whatever sits on it is white (--color-on-status-new), never the red itself.
 const onNew=declarations.filter(d=>!d.file.endsWith('tokens.css')&&d.prop==='background'&&d.value==='var(--color-status-new-bg)');
 assert.ok(onNew.length>0);
 for(const {file,context} of onNew){const color=declarations.find(d=>d.file===file&&d.context.join(' ')===context.join(' ')&&d.prop==='color');
  assert.equal(color?.value,'var(--color-on-status-new)',`${file}: ${context.join(' ')}`)}
 // --color-panel-muted only for disabled controls, loading skeletons and progress tracks.
 const muted=declarations.filter(d=>!d.file.endsWith('tokens.css')&&d.value.includes('var(--color-panel-muted)'));
 assert.ok(muted.length>0);
 for(const {file,context,prop,value} of muted)assert.match(context.join(' '),/disabled|skeleton|progress/,`${file}: ${context.join(' ')} { ${prop}: ${value} }`);
});

test('glass: --glass, --glass-strong, --blur and --aura, solid without backdrop-filter',()=>{
 for(const k of ['--glass','--glass-strong','--glass-line','--blur','--aura'])assert.ok(light[k],k);
 assert.equal(light['--blur'],'saturate(180%) blur(18px)');
 assert.match(light['--glass'],/^rgb\(255 255 255 \/ 0\.72\)$/);
 assert.match(light['--glass-strong'],/^rgb\(255 255 255 \/ 0\.88\)$/);
 const fallback=block('@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))',":root");
 assert.equal(fallback['--glass'],'var(--color-panel)');
 assert.equal(fallback['--glass-strong'],'var(--color-panel)');
});

// The declarations of one rule in one stylesheet, by its selector (and the at-rules around it).
const rule=(file,...context)=>{const found=declarations.filter(d=>d.file===file&&d.context.join(' | ')===context.join(' | '));
 assert.ok(found.length,`${file}: ${context.join(' | ')}`);return Object.fromEntries(found.map(d=>[d.prop,d.value]))};
const glassEdge=/(^|, )inset 0 0 0 1px var\(--glass-line\)$/;

test('glass in the shell (v2): aura behind the admin, sidebar and header as glass, the page scrolling under the header',()=>{
 const shell=rule('ui/shell.css','.app-shell');
 assert.equal(shell['background-color'],'var(--color-surface)');
 assert.equal(shell['background-image'],'var(--aura)');
 // The glass sits on a ::before layer: backdrop-filter on the sidebar or header itself would make it the containing
 // block of fixed children (the chip panels on phones, dialogs opened from the sidebar).
 const layer=rule('ui/shell.css','.app-sidebar::before, .app-topbar::before');
 assert.equal(layer.background,'var(--glass)');
 assert.equal(layer['backdrop-filter'],'var(--blur)');
 assert.equal(layer['z-index'],'-1');
 assert.equal(rule('ui/shell.css','.sidebar-overlay .app-sidebar::before').background,'var(--glass-strong)','the drawer over the page');
 for(const layerOf of ['.app-sidebar','.app-topbar']){
  const own=rule('ui/shell.css',layerOf);
  assert.equal(own.background,'transparent',layerOf);
  assert.ok(!('backdrop-filter' in own)&&!('-webkit-backdrop-filter' in own),`${layerOf}: no backdrop-filter on the element itself`);
 }
 assert.equal(rule('ui/shell.css','.app-sidebar').isolation,'isolate','the glass layer stays inside the sidebar');
 assert.equal(rule('ui/shell.css','.app-sidebar')['border-right'],'1px solid var(--glass-line)');
 const topbar=rule('ui/shell.css','.app-topbar');
 assert.equal(topbar.position,'absolute','the header lies over the page');
 assert.equal(topbar['border-bottom'],'1px solid var(--glass-line)');
 assert.equal(rule('ui/shell.css','.app-frame').position,'relative');
 const main=rule('ui/shell.css','.app-main');
 assert.match(main.padding,/^calc\(var\(--topbar-offset, var\(--topbar-height\)\) \+ var\(--space-6\)\) /,'the page starts below the header');
 assert.match(main['scroll-padding-top'],/var\(--topbar-offset, var\(--topbar-height\)\)/);
 const phone=rule('ui/shell.css','@media (max-width: 640px)','.app-topbar');
 assert.equal(phone.position,'sticky','phones scroll the page, the glass header stays on top');
 assert.equal(phone.inset,'0 auto auto');
 assert.equal(rule('ui/shell.css','.topbar-chip').background,'var(--glass-strong)','the acceptance chip');
});

test('glass on the floating layers (v2): dialogs, sheets and popovers in the strong glass with a glass hairline',()=>{
 for(const [file,selector] of [['ui/components.css','.sheet'],['ui/base.css','.modal'],['ui/shell.css','.topbar-panel'],['ui/components.css','.menu-pop']]){
  const layer=rule(file,selector);
  assert.equal(layer.background,'var(--glass-strong)',selector);
  assert.equal(layer['backdrop-filter'],'var(--blur)',selector);
  assert.equal(layer.border,'0',`${selector}: the edge is the inset glass line`);
  assert.match(layer['box-shadow'],/^var\(--shadow-(dialog|pop)\), /,selector);
  assert.match(layer['box-shadow'],glassEdge,selector);
 }
 for(const [file,selector,prop] of [['ui/components.css','.sheet-head','border-bottom'],['ui/components.css','.sheet-foot','border-top'],['ui/base.css','.modal-foot','border-top']])
  assert.equal(rule(file,selector)[prop],'1px solid var(--glass-line)',selector);
});

test('glass: every backdrop-filter has its -webkit- twin (Safari) and uses --blur',()=>{
 const filters=declarations.filter(d=>!d.file.endsWith('tokens.css')&&d.prop==='backdrop-filter');
 assert.ok(filters.length>=4);
 for(const {file,context,value} of filters){
  const where=`${file}: ${context.join(' | ')}`;
  assert.equal(value,'var(--blur)',where);
  assert.equal(rule(file,...context)['-webkit-backdrop-filter'],'var(--blur)',where);
 }
});

test('primary button (v2): sheen and indigo glow, the focus ring wins',()=>{
 assert.equal(light['--shadow-primary'],'inset 0 1px 0 rgb(255 255 255 / 0.16), 0 1px 2px rgb(68 50 132 / 0.22), 0 6px 14px -6px rgb(68 50 132 / 0.45)');
 assert.equal(rule('ui/components.css','.btn-primary:not(:disabled)')['box-shadow'],'var(--shadow-primary)');
 assert.equal(rule('ui/components.css','.btn-primary:focus-visible')['box-shadow'],'var(--ring)');
 assert.equal(rule('ui/base.css','button:not([class]):not(:disabled)')['box-shadow'],'var(--shadow-primary)','a bare <button> is the primary action');
 assert.equal(rule('ui/base.css','button:not([class]):focus-visible')['box-shadow'],'var(--ring)');
});

// WCAG 2.1 contrast of text on its background.
const rgb=hex=>{const h=hex.replace('#','');const n=h.length===3?h.split('').map(c=>c+c).join(''):h;return [0,2,4].map(i=>parseInt(n.slice(i,i+2),16)/255)};
const lum=hex=>{const [r,g,b]=rgb(hex).map(c=>c<=0.03928?c/12.92:((c+0.055)/1.055)**2.4);return 0.2126*r+0.7152*g+0.0722*b};
const contrast=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return (x+0.05)/(y+0.05)};
const TEXT_PAIRS=[
 ...['surface','panel','panel-muted','row-inactive','lane'].flatMap(bg=>[['text',bg],['text-muted',bg]]),
 ['on-primary','primary'],['on-accent','accent'],['on-alarm','alarm'],['accent-text','panel'],['accent-text','accent-soft'],['text','accent-soft'],
 ['on-status-new','status-new-bg'],
 ...['confirmed','preparing','ready','done','cancelled'].flatMap(s=>[[`status-${s}`,`status-${s}-bg`],[`status-${s}`,'panel']]),
 ...['ok','warn','danger'].flatMap(t=>[[t,`${t}-bg`],['text',`${t}-bg`],[t,'panel']]),
 ['text-muted','status-done-bg'],['text','alarm-soft'],
];
test('tokens: text colours meet WCAG AA (4.5:1) on their backgrounds (base, admin light and admin dark)',()=>{
 for(const [name,values] of [['hell',light],['admin hell',adminLight],['admin dunkel',adminDark]])for(const [fg,bg] of TEXT_PAIRS){
  const ratio=contrast(values[`--color-${fg}`],values[`--color-${bg}`]);
  assert.ok(ratio>=4.5,`${name}: ${fg} auf ${bg} = ${ratio.toFixed(2)}:1`);
 }
 assert.ok(contrast(light['--color-sample-home-text'],light['--color-sample-home-panel'])>=4.5,'icon sample on the home screen');
});

// Non-text contrast (WCAG 1.4.11): edges of inputs, checkboxes and switches, and the "Neu" red as an edge or icon,
// at least 3:1 on the white panel.
test('tokens: input edges and the logo red meet 3:1, indigo and red meet AA where they carry text',()=>{
 for(const [name,values] of [['hell',light],['admin hell',adminLight],['admin dunkel',adminDark]]){
  for(const bg of ['panel','surface']){
   const edge=contrast(values['--color-control-line'],values[`--color-${bg}`]);
   assert.ok(edge>=3,`${name}: control-line auf ${bg} = ${edge.toFixed(2)}:1`);
   const red=contrast(values['--color-status-new'],values[`--color-${bg}`]);
   assert.ok(red>=3,`${name}: status-new auf ${bg} = ${red.toFixed(2)}:1`);
  }
  assert.ok(contrast(values['--color-line-strong'],values['--color-panel'])<contrast(values['--color-control-line'],values['--color-panel']),`${name}: control-line is stronger than line-strong`);
 }
 // The values of the v2 report: indigo on white and white on indigo 10.3:1, white on the logo red 4.97:1.
 assert.ok(contrast(light['--color-primary'],'#ffffff')>=10);
 assert.ok(contrast(light['--color-on-alarm'],light['--color-alarm'])>=4.9);
 assert.ok(contrast(light['--color-accent-text'],light['--color-accent-soft'])>=8.5);
});

// Shell (UX v2): page width, nav badge kinds, user initials and the shell stylesheet.
test('page width: work surfaces use the full width, every other page is centred at --page-max',()=>{
 assert.deepEqual([...sidebar.FULL_WIDTH_VIEWS].sort(),['documents','kitchen','orders','products','theke']);
 for(const view of roles.ALL_VIEWS)assert.equal(sidebar.isFullWidth(view),sidebar.FULL_WIDTH_VIEWS.includes(view),view);
 const page=Object.fromEntries(declarations.filter(d=>d.file.endsWith('shell.css')&&d.context.join(' ')==='.app-page').map(d=>[d.prop,d.value]));
 assert.equal(page['max-width'],'var(--page-max)');
 assert.equal(page.margin,'0 auto');
 assert.ok(declarations.some(d=>d.file.endsWith('shell.css')&&d.context.join(' ')==='.app-page-wide'&&d.prop==='max-width'&&d.value==='none'));
});

test('nav badges: three kinds by view, a count of 0 shows nothing',()=>{
 assert.deepEqual(sidebar.navBadge('orders',2),{count:2,kind:'alarm'});
 assert.deepEqual(sidebar.navBadge('delivery',1),{count:1,kind:'alarm'});
 assert.deepEqual(sidebar.navBadge('documents',3),{count:3,kind:'neutral'});
 assert.deepEqual(sidebar.navBadge('fraud',1),{count:1,kind:'neutral'});
 assert.deepEqual(sidebar.navBadge('products',4),{count:4,kind:'agent'});
 assert.deepEqual(sidebar.navBadge('agents',2),{count:2,kind:'agent'});
 assert.deepEqual(sidebar.navBadge('settings',1),{count:1,kind:'neutral'});
 for(const count of [0,undefined,-1])assert.equal(sidebar.navBadge('orders',count),undefined,String(count));
 const css=kind=>Object.fromEntries(declarations.filter(d=>d.file.endsWith('shell.css')&&d.context.join(' ')===`.nav-badge${kind}`).map(d=>[d.prop,d.value]));
 assert.equal(css('').background,'transparent','neutral is outlined');
 assert.equal(css('')['box-shadow'],'inset 0 0 0 1px var(--color-line-strong)');
 assert.equal(css('-alarm').background,'var(--color-alarm)');
 assert.equal(css('-alarm').color,'var(--color-on-alarm)');
 assert.equal(css('-agent').background,'var(--color-accent)');
 assert.equal(css('-agent').color,'var(--color-on-accent)');
});

test('user button: initials from the sign-in e-mail',()=>{
 assert.equal(sidebar.userInitials('deniz.kaya@koefteman.example'),'DK');
 assert.equal(sidebar.userInitials('info@koefteman.de'),'IN');
 assert.equal(sidebar.userInitials('özge_yılmaz@example.com'),'ÖY');
 for(const email of [null,undefined,'','@x'])assert.equal(sidebar.userInitials(email),'·',String(email));
});

test('shell stylesheet: the monogram tile in the logo red, sliders in the brand colour',()=>{
 const shell=declarations.filter(d=>d.file.endsWith('shell.css'));
 const tile=Object.fromEntries(shell.filter(d=>d.context.join(' ')==='.brand-monogram').map(d=>[d.prop,d.value]));
 assert.equal(tile.background,'var(--color-brand-red)');
 assert.equal(tile.color,'var(--color-on-alarm)');
 const range=declarations.find(d=>d.file.endsWith('base.css')&&d.context.join(' ')==="input[type='range']"&&d.prop==='accent-color');
 assert.equal(range?.value,'var(--color-primary)');
});

test('shell stylesheet: an uploaded logo stands free at its own proportions, in the rail scaled down and centred',()=>{
 const shell=declarations.filter(d=>d.file.endsWith('shell.css'));
 const rule=selector=>Object.fromEntries(shell.filter(d=>d.context.join(' ')===selector).map(d=>[d.prop,d.value]));
 const logo=rule('.brand-logo');
 assert.equal(logo.height,'28px','as tall as the brand row allows, not the 24 px tile');
 assert.equal(logo.width,'auto','the width follows the aspect ratio');
 assert.equal(logo['object-fit'],'contain','never cropped');
 assert.equal(logo['max-width'],'100%','a wide wordmark narrows before it pushes the caret out');
 for(const prop of ['background','box-shadow','border','border-radius'])assert.equal(logo[prop],undefined,`no ${prop}: no plate or frame`);
 const backing=(...context)=>Object.fromEntries(declarations.filter(d=>d.context.join(' | ')===context.join(' | ')).map(d=>[d.prop,d.value]));
 const rail=rule('.sidebar-rail .brand-logo');
 assert.equal(rail.width,'40px','a fixed box, so the rail cannot shrink it to nothing');assert.equal(rail.height,'28px');assert.equal(rail['object-position'],'center');
 assert.equal(rule('.sidebar-rail .brand-mark')['justify-content'],'center');
});

// Page patterns v2 (gap report C1-C6, C8, C10, C13, P4): the shared look lives in ui/components.css and ui/base.css.
const cssRule=(file,selector,media=null)=>Object.fromEntries(declarations.filter(d=>d.file.endsWith(file)&&d.context.at(-1)===selector&&(media?d.context[0]===media:d.context.length===1)).map(d=>[d.prop,d.value]));
test('page patterns v2: underline tabs, page header without eyebrow, KPI strip, empty state without a box',()=>{
 const tab=cssRule('components.css',".tab[aria-selected='true']::after");
 assert.equal(tab.height,'2px');assert.equal(tab.background,'var(--color-accent)');
 assert.equal(cssRule('components.css','.tab').background,'transparent','text tabs, no boxes');
 assert.equal(cssRule('components.css','.tabs')['border-bottom'],'1px solid var(--color-line)');
 assert.equal(cssRule('components.css','.page-header h1').margin,'0');
 const strip=cssRule('components.css','.key-figures');assert.equal(declarations.some(d=>d.file.endsWith('overview.css')&&d.context.length===1&&d.context[0]==='.key-figures'),false,'the strip is shared, not the overview\'s');
 assert.equal(strip.gap,'0');assert.equal(strip.border,'1px solid var(--color-line)');assert.equal(strip.overflow,'hidden');
 assert.equal(cssRule('components.css','.key-figures > .key-figure').border,'0','cells divided by hairlines, not boxed');
 const empty=cssRule('components.css','.empty-state');
 assert.equal(empty.border,undefined,'no dashed box');
 assert.equal(cssRule('components.css','.empty-state-icon').background,'var(--color-accent-soft)');
 assert.equal(cssRule('base.css','.empty, .catalog-empty').border,undefined);
});

test('page patterns v2: data table with toolbar, hover actions (always on touch), right-aligned tabular numbers and cards on phones',()=>{
 assert.equal(cssRule('components.css','.tbl .acts').opacity,'0');
 assert.equal(cssRule('components.css','.tbl .acts','@media (hover: none)').opacity,'1');
 assert.equal(cssRule('components.css',"table.tbl-stack .acts",'@media (max-width: 640px)').opacity,'1');
 assert.equal(cssRule('components.css','table.tbl-stack thead','@media (max-width: 640px)').display,'none');
 assert.equal(cssRule('components.css','table.tbl-stack td.hide-m','@media (max-width: 640px)').display,'none');
 const num=cssRule('components.css','.tbl .num');
 assert.equal(num['text-align'],'right');assert.equal(num['font-variant-numeric'],'tabular-nums');
 assert.equal(cssRule('components.css','.tbl th').background,'var(--color-panel)','header on white');
 assert.equal(cssRule('components.css','.tbl-tools')['border-bottom'],'1px solid var(--color-line)');
});

test('page patterns v2: editors as the right panel, badges agent and brand, notices 10/12, range inputs in the accent',()=>{
 assert.equal(cssRule('components.css','.sheet-backdrop-right')['place-items'],'stretch end');
 const right=cssRule('components.css','.sheet-right');
 assert.equal(right.width,'min(520px, 100%)');assert.equal(right.height,'100%');assert.equal(right['border-radius'],'0');
 assert.equal(cssRule('components.css','.sheet-right.sheet-wide').width,'min(560px, 100%)');
 assert.equal(cssRule('components.css','.badge-agent').background,'var(--color-agent-soft)');
 assert.equal(cssRule('components.css','.badge-brand').background,'var(--color-accent)');
 assert.equal(cssRule('components.css','.badge-brand').color,'var(--color-on-accent)');
 assert.equal(cssRule('components.css','.notice').padding,'10px var(--space-3)');
 assert.equal(cssRule('base.css',"input[type='range']")['accent-color'],'var(--color-primary)');
});

test('layers: the ⌘K palette stacks above every Sheet, dialog, drawer and popover, so it stays clickable over an open Sheet',()=>{
 const resolve=value=>{
  const v=value.trim();
  const ref=v.match(/^var\((--[\w-]+)\)$/);if(ref){assert.ok(ref[1] in light,`${ref[1]} is a token`);return resolve(light[ref[1]])}
  const sum=v.match(/^calc\((var\(--[\w-]+\))\s*([+-])\s*(\d+)\)$/);if(sum)return resolve(sum[1])+(sum[2]==='+'?1:-1)*Number(sum[3]);
  assert.match(v,/^-?\d+$/,`z-index ${v} resolves to a number`);return Number(v);
 };
 const layers=declarations.filter(d=>d.prop==='z-index').map(d=>({where:`${d.file} ${d.context.join(' | ')}`,z:resolve(d.value)}));
 const palette=layers.filter(l=>l.where.endsWith(' .cmdk-scrim'));
 assert.equal(palette.length,1);
 for(const other of layers.filter(l=>!l.where.endsWith(' .cmdk-scrim')))
  assert.ok(palette[0].z>other.z,`palette (${palette[0].z}) above ${other.where} (${other.z})`);
});
