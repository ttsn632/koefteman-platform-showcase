// The admin shell (redesign stage 1, src/AdminShell.tsx + src/ui/AppShell.tsx), mounted in jsdom: business tile and
// switcher, the search field in the top bar ("Suchen ⌘K", ⇧⌘K for the palette), nav groups and badge kinds, the Agent
// button (panel "Noch nicht aktiv"), the theme button and Darstellung in the user menu, the phone drawer instead of a
// tab bar and the page width. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountShell} from './mount-shell.mjs';

const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

test('brand: monogram tile and name without a logo; with one only the logo, without a tile; the rail shows just the logo or tile',async()=>{
 const page=await mountShell();
 try{
  assert.equal(text(page.$('.app-ws .brand-monogram')),'K');
  assert.equal(text(page.$('.app-ws .brand-name')),'Köfteman');
  assert.equal(page.$('.app-ws').getAttribute('aria-label'),'Betrieb: Köfteman');
  await page.rerender({logoUrl:'https://koefteman.de/images/logo.svg'});
  assert.equal(page.$('.app-ws .brand-tile'),null,'no tile around the logo');
  assert.equal(page.$('.app-ws .brand-name'),null,'the name does not stand next to the logo again');
  const img=page.$('.app-ws .brand-mark > img.brand-logo');
  assert.equal(img?.getAttribute('src'),'https://koefteman.de/images/logo.svg');
  assert.equal(img.getAttribute('alt'),'Köfteman');
  assert.equal(page.$('.app-ws').getAttribute('aria-label'),'Betrieb: Köfteman');
  assert.ok(page.$('.app-ws > .icon'),'the switcher caret stays');
  // A logo that cannot be loaded falls back to tile and name.
  img.dispatchEvent(new page.win.Event('error'));
  await page.rerender({});
  assert.equal(text(page.$('.app-ws .brand-monogram')),'K');
  assert.equal(text(page.$('.app-ws .brand-name')),'Köfteman');
 }finally{await page.done()}
 const rail=await mountShell({mode:'rail'});
 try{
  assert.ok(rail.$('.app-shell.sidebar-rail .app-ws .brand-monogram'),'the rail shows the tile');
  assert.equal(rail.$('.app-ws').title,'Köfteman','tooltip with the name');
  await rail.rerender({logoUrl:'https://koefteman.de/images/logo.svg'});
  assert.ok(rail.$('.app-shell.sidebar-rail .app-ws .brand-mark > img.brand-logo'),'the rail shows only the logo');
  assert.equal(rail.$('.app-ws .brand-tile'),null);
 }finally{await rail.done()}
});

test('brand popover: lists the businesses, marks the current one and switches',async()=>{
 const page=await mountShell({memberships:[{tenantId:'t1',name:'Köfteman'},{tenantId:'t2',name:'Restaurant Roma'}]});
 try{
  assert.equal(page.$('.ws-menu'),null);
  await page.click(page.$('.app-ws'));
  const items=[...page.$('.ws-menu').querySelectorAll('.menu-item')];
  assert.deepEqual(items.map(b=>text(b.querySelector('.menu-item-label'))),['Köfteman','Restaurant Roma']);
  assert.equal(items[0].getAttribute('aria-current'),'true');
  assert.deepEqual(items.map(b=>text(b.querySelector('.brand-monogram'))),['K','R']);
  await page.rerender({logoUrl:'https://koefteman.de/images/logo.svg'});
  assert.deepEqual([...page.$$('.ws-menu .menu-item')].map(b=>text(b.querySelector('.brand-monogram'))),['K','R'],'the menu keeps the tiles, no logo squeezed in');
  assert.equal(page.$('.ws-menu img'),null);
  await page.click(items[0]);
  assert.deepEqual(page.calls.switchTenant,[],'choosing the current business only closes');
  assert.equal(page.$('.ws-menu'),null);
  await page.click(page.$('.app-ws'));
  await page.click(page.$$('.ws-menu .menu-item')[1]);
  assert.deepEqual(page.calls.switchTenant,['t2']);
 }finally{await page.done()}
});

test('search: "Suchen ⌘K" in the top bar and ⌘K open the palette "Suchen oder fragen" (no Usta on the page); ✕/esc and ⌘K close it',async()=>{
 const page=await mountShell();
 try{
  assert.equal(page.$('.app-sidebar .app-search'),null,'the search moved from the sidebar into the top bar');
  const search=page.$('.app-topbar .app-search');
  assert.equal(text(search.querySelector('.app-search-label')),'Suchen …');
  assert.equal(search.getAttribute('aria-label'),'Suchen');
  assert.equal(text(search.querySelector('kbd')),'⌘K');
  await page.click(search);
  assert.ok(page.$('[role="dialog"][aria-label="Suchen oder fragen"]'));
  assert.equal(page.doc.activeElement,page.$('.cmdk input'),'the field has the focus');
  await page.click(page.$('.cmdk button[aria-label="Schließen"]'));
  assert.equal(page.$('[role="dialog"]'),null);
  await page.key({key:'k',metaKey:true});
  assert.ok(page.$('[role="dialog"][aria-label="Suchen oder fragen"]'));
  await page.key({key:'k',metaKey:true});
  assert.equal(page.$('[role="dialog"]'),null,'⌘K again closes it');
  await page.key({key:'k',metaKey:true,shiftKey:true});
  assert.ok(page.$('[role="dialog"][aria-label="Suchen oder fragen"]'),'⇧⌘K: the palette of pages and commands');
  await page.key({key:'Escape'});
  assert.equal(page.$('[role="dialog"]'),null);
 }finally{await page.done()}
});

test('header: search on the left; status, alarm, theme and the Agent button on the right; every page keeps its width rule',async()=>{
 const page=await mountShell({current:'products',status:'STATUS',alerts:'ALARM'});
 try{
  assert.ok(page.$('.app-topbar > .app-search, .app-topbar .app-search'));
  const actions=page.$('.app-topbar-actions');
  assert.equal(text(actions.querySelector('.app-topbar-status')),'STATUS');
  assert.equal(text(actions.querySelector('.app-topbar-alerts')),'ALARM');
  assert.ok(actions.querySelector('.app-theme-btn'));
  assert.equal(text(actions.querySelector('.agent-btn')),'Agent');
  assert.ok(page.$('.app-page.app-page-wide'),'Sortiment uses the full width');
  await page.rerender({current:'overview'});
  assert.ok(page.$('.app-page')&&!page.$('.app-page-wide'),'Übersicht is centred at --page-max');
 }finally{await page.done()}
});

test('theme: the top bar button switches between Hell and Dunkel and is saved for this person',async()=>{
 const page=await mountShell();
 try{
  // System at first (no data-theme); this jsdom's matchMedia answers (prefers-color-scheme: dark) with true.
  const button=()=>page.$('.app-theme-btn');
  assert.equal(page.doc.documentElement.dataset.theme,undefined);
  assert.equal(button().getAttribute('aria-label'),'Hell anzeigen');
  await page.click(button());
  assert.equal(page.doc.documentElement.dataset.theme,'light');
  assert.equal(button().getAttribute('aria-label'),'Dunkel anzeigen');
  assert.equal(page.win.localStorage.getItem('koefteman-admin-theme:deniz.kaya@koefteman.example'),'light');
  await page.click(button());
  assert.equal(page.doc.documentElement.dataset.theme,'dark');
  assert.equal(page.win.localStorage.getItem('koefteman-admin-theme:deniz.kaya@koefteman.example'),'dark');
  page.win.localStorage.removeItem('koefteman-admin-theme:deniz.kaya@koefteman.example');page.win.localStorage.removeItem('koefteman-admin-theme-last');
 }finally{await page.done()}
});

test('Agent button: on a wide screen the panel is its own column, open by default and "Noch nicht aktiv"; the button and ⌘J toggle it',async()=>{
 const page=await mountShell();
 try{
  const agent=()=>page.$('.agent-btn');
  assert.equal(agent().getAttribute('aria-pressed'),'true','open by default on a wide screen');
  const panel=page.$('aside.agent-panel.agent-panel-column');
  assert.ok(panel,'the panel is a column next to the page');
  assert.equal(panel.getAttribute('role'),null,'a column, not a dialog');
  assert.ok(page.$('.app-shell.agent-layout-column'));
  assert.equal(text(panel.querySelector('.agent-status')),'Noch nicht aktiv');
  assert.match(text(panel),/Der Agent wird gerade angebunden/);
  await page.click(agent());
  assert.equal(page.$('.agent-panel'),null);
  assert.equal(agent().getAttribute('aria-pressed'),'false');
  assert.equal(page.$('.app-shell.agent-layout-column'),null);
  await page.key({key:'j',metaKey:true});
  assert.ok(page.$('.agent-panel'));
  await page.key({key:'j',ctrlKey:true});
  assert.equal(page.$('.agent-panel'),null);
 }finally{await page.done()}
});

test('navigation: groups Betrieb (no heading), Büro, Wachstum and System, badge kinds, counts of 0 hidden',async()=>{
 const page=await mountShell({allowed:['overview','orders','delivery','loyalty','fraud','products','documents','agents','settings'],badges:{orders:2,delivery:0,fraud:1,documents:3,products:0,agents:0}});
 try{
  assert.deepEqual(page.$$('.app-nav-group').map(g=>g.getAttribute('aria-label')),['Betrieb','Büro','Wachstum','System']);
  assert.deepEqual(page.$$('.app-nav-group[aria-label="Betrieb"] .nav-label').map(text),['Übersicht','Bestellungen','Lieferung','Sortiment']);
  assert.deepEqual(page.$$('.app-nav-group[aria-label="Büro"] .nav-label').map(text),['Belege']);
  assert.deepEqual(page.$$('.app-nav-group[aria-label="Wachstum"] .nav-label').map(text),['Treueprogramm','Prüfliste']);
  assert.deepEqual(page.$$('.app-nav-group[aria-label="System"] .nav-label').map(text),['Agenten','Einstellungen']);
  const badge=label=>page.$$('.nav-item').find(b=>text(b.querySelector('.nav-label'))===label).querySelector('.nav-badge');
  assert.equal(badge('Bestellungen').className,'nav-badge nav-badge-alarm');
  assert.equal(text(badge('Bestellungen')),', 2 neu');
  assert.equal(badge('Prüfliste').className,'nav-badge nav-badge-neutral');
  assert.equal(text(badge('Belege')),', 3 offen');
  for(const label of ['Lieferung','Sortiment','Agenten'])assert.equal(badge(label),null,label);
  await page.click(page.$$('.nav-item').find(b=>text(b)==='Agenten'));
  assert.deepEqual(page.calls.select,['agents']);
 }finally{await page.done()}
});

test('user menu: initials, e-mail and role; Einstellungen, Darstellung (System, Hell, Dunkel), Tastenkürzel and Abmelden',async()=>{
 const page=await mountShell();
 try{
  assert.equal(text(page.$('.app-user .avatar')),'DK');
  assert.equal(text(page.$('.app-user-who b')),'deniz.kaya@koefteman.example');
  assert.equal(text(page.$('.app-user-who small')),'Inhaber');
  assert.equal(page.$('.app-sidebar-foot .segmented'),null,'the theme is no longer a block in the foot');
  await page.click(page.$('.app-user'));
  const menu=page.$('.user-menu');
  assert.deepEqual([...menu.querySelectorAll('.menu-item-label')].map(text),['Einstellungen','Tastenkürzel','Abmelden']);
  const darstellung=menu.querySelector('[role="radiogroup"][aria-label="Darstellung"]');
  assert.ok(darstellung,'Darstellung in the user menu');
  const radios=[...darstellung.querySelectorAll('[role="radio"]')];
  assert.deepEqual(radios.map(r=>r.getAttribute('aria-label')||text(r)),['System','Hell','Dunkel']);
  assert.equal(radios[0].getAttribute('aria-checked'),'true');
  await page.click(radios[2]);
  assert.equal(page.doc.documentElement.dataset.theme,'dark');
  await page.click(page.$$('.user-menu [role="radio"]')[0]);
  assert.equal(page.doc.documentElement.dataset.theme,undefined,'System again: the system setting decides');
  if(!page.$('.user-menu'))await page.click(page.$('.app-user'));
  await page.click(page.$$('.user-menu .menu-item').find(b=>text(b)==='Tastenkürzel'));
  assert.equal(text(page.$('[role="dialog"] h2')),'Tastenkürzel');
  assert.deepEqual(page.$$('[role="dialog"] .shortcut-list dt').map(text),['⌘K / Strg+K','⇧⌘K / Strg+Umschalt+K','⌘J / Strg+J','Esc']);
  await page.click(page.$('[role="dialog"] button[aria-label="Schließen"]'));
  await page.click(page.$('.app-user'));
  await page.click(page.$$('.user-menu .menu-item').find(b=>text(b)==='Einstellungen'));
  assert.deepEqual(page.calls.select,['settings']);
 }finally{await page.done()}
 const staff=await mountShell({allowed:['overview','orders'],role:'staff'});
 try{
  await staff.click(staff.$('.app-user'));
  assert.ok(!staff.$$('.user-menu .menu-item').some(b=>text(b)==='Einstellungen'),'only roles with Einstellungen get the entry');
  assert.equal(text(staff.$('.app-user-who small')),'Service');
 }finally{await staff.done()}
});

test('phone: no tab bar; the search stays in the header; the menu button opens the drawer with groups, status and user',async()=>{
 const page=await mountShell({mode:'rail',screen:'phone',current:'products',status:'STATUS'});
 try{
  assert.equal(page.$('.app-bottom-nav'),null);
  assert.equal(page.$('.more-sheet'),null);
  assert.ok(page.$('.app-shell.sidebar-drawer'),'no rail classes on the phone');
  assert.equal(page.$('.app-topbar-status'),null,'the acceptance chip moves into the drawer');
  assert.ok(page.$('.app-topbar .app-search'),'the search in the one-line header');
  assert.equal(page.$('.agent-btn').getAttribute('aria-label'),'Agent');
  const menu=page.$('.app-menu-btn');
  assert.equal(menu.getAttribute('aria-expanded'),'false');
  await page.click(menu);
  assert.ok(page.$('.app-shell.drawer-open'));
  const drawer=page.$('#app-sidebar');
  assert.equal(drawer.getAttribute('role'),'dialog');
  assert.equal(page.doc.activeElement,drawer.querySelector('.app-drawer-close'),'focus moves into the drawer');
  assert.equal(text(drawer.querySelector('.app-drawer-status')),'STATUS');
  assert.ok(drawer.querySelector('.app-user'));
  assert.deepEqual([...drawer.querySelectorAll('.app-nav-group')].map(g=>g.getAttribute('aria-label')),['Betrieb','System']);
  await page.click([...drawer.querySelectorAll('.nav-item')].find(b=>text(b)==='Bestellungen'));
  assert.deepEqual(page.calls.select,['orders']);
  assert.equal(page.$('.app-shell.drawer-open'),null,'choosing a view closes the drawer');
  await page.click(page.$('.app-menu-btn'));
  await page.key({key:'Escape'});
  assert.equal(page.$('.app-shell.drawer-open'),null,'Escape closes the drawer');
  assert.equal(page.doc.activeElement,page.$('.app-menu-btn'),'focus returns to the menu button');
  await page.click(page.$('.app-menu-btn'));
  await page.click(page.$('#app-sidebar .app-user'));
  assert.ok(page.$('.user-menu'));
  await page.key({key:'Escape'});
  assert.equal(page.$('.user-menu'),null,'Escape closes the user menu');
  assert.ok(page.$('.app-shell.drawer-open'),'and leaves the drawer open');
  await page.click(page.$('#app-sidebar .app-user'));
  await page.click(page.$$('.user-menu .menu-item').find(b=>text(b)==='Einstellungen'));
  assert.deepEqual(page.calls.select,['orders','settings']);
  assert.equal(page.$('.user-menu'),null);
  assert.equal(page.$('.app-shell.drawer-open'),null,'opening Einstellungen from the drawer closes the drawer');
 }finally{await page.done()}
});

test('iPad overlay: search, Tastenkürzel and ⌘J close the overlay; Escape closes only a Sheet open over it',async()=>{
 const page=await mountShell({mode:'overlay',screen:'tablet'});
 try{
  await page.click(page.$('.app-topbar .app-search'));
  assert.deepEqual(page.calls.toggleSidebar,[false],'search from the overlay closes it');
  assert.ok(page.$('[role="dialog"][aria-label="Suchen oder fragen"]'));
  page.calls.toggleSidebar.length=0;
  await page.key({key:'Escape'});
  assert.equal(page.$('[role="dialog"]'),null,'Escape closes the palette');
  assert.deepEqual(page.calls.toggleSidebar,[],'and leaves the overlay alone');
  await page.click(page.$('.app-user'));
  await page.click(page.$$('.user-menu .menu-item').find(b=>text(b)==='Tastenkürzel'));
  assert.deepEqual(page.calls.toggleSidebar,[false],'Tastenkürzel from the overlay closes it');
  await page.key({key:'Escape'});
  assert.deepEqual(page.calls.toggleSidebar,[false]);
  await page.key({key:'j',metaKey:true});
  assert.deepEqual(page.calls.toggleSidebar,[false,false],'⌘J closes the overlay');
  await page.key({key:'Escape'});
  assert.deepEqual(page.calls.toggleSidebar,[false,false]);
  await page.key({key:'Escape'});
  assert.deepEqual(page.calls.toggleSidebar,[false,false,false],'with nothing on top, Escape closes the overlay');
 }finally{await page.done()}
});

test('density: on a board the page and its header switch to the operating mode, the sidebar keeps the standard size',async()=>{
 const page=await mountShell({allowed:['overview','kitchen','products'],current:'kitchen',density:'betrieb'});
 try{
  assert.equal(page.$('.app-shell').dataset.density,'standard');
  assert.equal(page.$('.app-sidebar').closest('[data-density]').dataset.density,'standard');
  assert.equal(page.$('.app-frame').dataset.density,'betrieb');
 }finally{await page.done()}
 const kitchen=await mountShell({current:'overview',density:'betrieb',role:'kitchen'});
 try{assert.equal(kitchen.$('.app-shell').dataset.density,'betrieb','the kitchen role keeps the operating mode everywhere')}finally{await kitchen.done()}
});

test('header in a narrow main area (1440 px with the agent panel open): chips and Agent button become icons, their names and tooltips stay',async()=>{
 // The shell measures its header (ResizeObserver); here it reports the width the header has at 1440 px with sidebar and panel.
 let width=816;const observers=[];const saved=globalThis.ResizeObserver;
 globalThis.ResizeObserver=class{constructor(cb){this.cb=cb;observers.push(this)}observe(el){el.getBoundingClientRect=()=>({width,height:64});this.cb([])}disconnect(){}};
 const {readFileSync}=await import('node:fs');const {act,createElement:h}=await import('react');
 const chip=h('button',{type:'button',className:'topbar-chip acceptance-chip open',title:'Nimmt Bestellungen an'},h('span',{className:'chip-long'},'Bestellannahme offen'));
 const page=await mountShell({current:'products',status:chip});
 try{
  const style=page.doc.createElement('style');style.textContent=readFileSync(new URL('../src/ui/shell.css',import.meta.url),'utf8');page.doc.head.appendChild(style);
  const header=page.$('.app-topbar');
  assert.ok(header.classList.contains('app-topbar-compact'),'the narrow header is compact');
  const hidden=el=>{const s=page.win.getComputedStyle(el);return s.position==='absolute'&&s.width==='1px'&&s.overflow==='hidden'};
  const agent=page.$('.agent-btn');
  assert.ok(hidden(agent.querySelector('.agent-btn-label')),'the Agent label is visually hidden');
  assert.equal(text(agent),'Agent','…but stays the button\'s accessible name');
  assert.equal(agent.title,'Agent (⌘J)');
  const acceptance=page.$('.acceptance-chip');
  assert.ok(hidden(acceptance.querySelector('.chip-long')),'the acceptance chip shows only its dot');
  assert.equal(text(acceptance),'Bestellannahme offen','its full text is its accessible name');
  assert.equal(acceptance.title,'Nimmt Bestellungen an');
  const theme=page.$('.app-theme-btn');
  assert.equal(theme.getAttribute('aria-label'),theme.title);
  // A wide header keeps the texts visible.
  width=1360;await act(async()=>{for(const o of observers)o.cb([])});
  assert.equal(page.$('.app-topbar').classList.contains('app-topbar-compact'),false);
  assert.equal(hidden(page.$('.agent-btn-label')),false,'the Agent label is visible again');
 }finally{await page.done();globalThis.ResizeObserver=saved}
});
