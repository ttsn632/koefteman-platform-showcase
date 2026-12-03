// Admin icons on Lucide: every IconName resolves to a Lucide icon, the navigation follows the redesign's table, the
// rendered SVG is 16 px by default with a 1.5 px stroke whatever the size (absoluteStrokeWidth), stays decorative
// (aria-hidden, class "icon") and the version is pinned. Rendered with react-dom/server, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadModule} from './load-module.mjs';

const src=file=>readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8');
const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
const RESOLVED={react:import.meta.resolve('react'),'react/jsx-runtime':import.meta.resolve('react/jsx-runtime'),'lucide-react':import.meta.resolve('lucide-react')};
const tsx=(file,imports={})=>{let js=ts.transpileModule(src(file),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries({...RESOLVED,...imports}))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return dataUrl(js)};
const iconUrl=tsx('ui/Icon.tsx');
const {default:Icon,ICONS,ICON_SIZE,ICON_STROKE}=await import(iconUrl);
const {default:Button,ButtonLink}=await import(tsx('ui/Button.tsx',{'./Icon':iconUrl}));
const {VIEW_LABELS}=await loadModule('../src/AdminShell.tsx');
const {PLATFORM_LABELS}=await loadModule('../src/platformModel.ts');
const lucide=await import(RESOLVED['lucide-react']);
const {createElement}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');
const render=props=>renderToStaticMarkup(createElement(Icon,props));
const attr=(html,name)=>html.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
const svgSize=html=>{const svg=html.match(/<svg\b[^>]*>/)?.[0]??'';return attr(svg,'width')};

// Section 6.2 of the redesign: one Lucide icon per admin view.
const NAVIGATION={overview:'LayoutDashboard',orders:'ClipboardList',theke:'Store',kiosks:'Monitor',menuBoards:'Tv',kitchen:'ChefHat',haccp:'Thermometer',timeClock:'Clock',delivery:'Truck',promotions:'TicketPercent',banners:'Image',adAssets:'Megaphone',flyers:'GalleryHorizontal',
 referrals:'UserPlus',upselling:'TrendingUp',statistics:'ChartColumn',fraud:'ShieldAlert',customers:'Users',newsletter:'Mail',products:'Utensils',ingredients:'Carrot',
 staff:'IdCard',myStaffForm:'FileUser',documents:'FileText',legal:'Scale',integrations:'Plug',notifications:'Bell',team:'UserRoundCog',settings:'Settings',
 agents:'Bot',loyalty:'Stamp',
 // Chef-Chat (docs/CHEF_BRIEFING.md): Usta's chat with the morning briefing.
 chef:'MessageSquare',
 // E-Mails (docs/USTA_MAIL.md): the business's mailbox as Usta read it, drafts and send log.
 mail:'Inbox',
 // Platform area (/plattform, own sidebar): Betriebe, Systemzustand and Usta-Testküche.
 platformTenants:'Building',platformHealth:'Activity',platformUsta:'FlaskConical'};

test('every IconName resolves to a Lucide icon and renders one svg with drawing', () => {
 const names=Object.keys(ICONS);
 assert.ok(names.length>=49);
 const lucideIcons=new Set(Object.values(lucide));
 for(const name of names){
  assert.ok(lucideIcons.has(ICONS[name]),`${name} is not a lucide-react export`);
  const html=render({name});
  assert.match(html,/^<svg [^>]*>.+<\/svg>$/,`${name} renders no svg`);
  assert.match(html,/<(path|circle|rect|line|polyline|polygon|ellipse)\b/,`${name} draws nothing`);
 }
});

test('navigation icons follow the redesign table, one per view of the role model and of the platform area', () => {
 for(const[view,icon]of Object.entries(NAVIGATION))assert.equal(ICONS[view],lucide[icon],`${view} should be ${icon}`);
 assert.deepEqual([...Object.keys(VIEW_LABELS),...Object.keys(PLATFORM_LABELS)].sort(),Object.keys(NAVIGATION).sort());
});

test('agents map to Bot and AI elements use sparkles', () => {
 assert.equal(ICONS.agents,lucide.Bot);
 assert.equal(ICONS.sparkles,lucide.Sparkles);
 const html=renderToStaticMarkup(createElement(Button,{icon:'sparkles',variant:'ghost',size:'sm',children:'Mit KI neu auslesen'}));
 assert.equal(svgSize(html),'16');
 assert.match(html,/Mit KI neu auslesen/);
 assert.ok(html.includes('<svg'),'AI action renders a sparkles icon');
});

test('16 px by default, stroke 1.5 px whatever the size, decorative, current colour', () => {
 assert.equal(ICON_SIZE,16);
 assert.equal(ICON_STROKE,1.5);
 const html=render({name:'overview'});
 assert.equal(attr(html,'width'),'16');
 assert.equal(attr(html,'height'),'16');
 assert.equal(attr(html,'viewBox'),'0 0 24 24');
 assert.equal(attr(html,'stroke'),'currentColor');
 assert.equal(attr(html,'aria-hidden'),'true');
 assert.equal(attr(html,'focusable'),'false');
 assert.ok(attr(html,'class').split(' ').includes('icon'));
 // absoluteStrokeWidth scales the stroke against the 24 grid so it is 1.5 px on screen at every size.
 for(const size of [14,16,18,20,28]){
  const sized=render({name:'check',size});
  assert.equal(attr(sized,'width'),String(size));
  assert.equal(Number(attr(sized,'stroke-width'))*size/24,1.5,`stroke at ${size} px`);
 }
});

test('wrong picks corrected: send for Lexware, navigate for delivery Navigation; lg icons are 20 px', () => {
 assert.equal(ICONS.send,lucide.Send);
 assert.equal(ICONS.navigate,lucide.Navigation);
 const send=renderToStaticMarkup(createElement(Button,{icon:'send',children:'An Lexware senden'}));
 assert.match(send,/An Lexware senden/);
 assert.equal(svgSize(send),'16');
 const navigate=renderToStaticMarkup(createElement(ButtonLink,{size:'lg',icon:'navigate',href:'#',children:'Navigation'}));
 assert.match(navigate,/Navigation/);
 assert.equal(svgSize(navigate),'20');
 const phone=renderToStaticMarkup(createElement(ButtonLink,{size:'lg',icon:'phone',href:'tel:1',children:'Anrufen'}));
 assert.match(phone,/Anrufen/);
 assert.equal(svgSize(phone),'20');
 const md=renderToStaticMarkup(createElement(Button,{icon:'check',children:'Ok'}));
 assert.equal(svgSize(md),'16');
});

test('lucide-react is pinned to an exact version', () => {
 const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 assert.match(pkg.dependencies['lucide-react'],/^\d+\.\d+\.\d+$/);
});
