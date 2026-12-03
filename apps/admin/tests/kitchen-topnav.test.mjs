// The kitchen without a sidebar: the kitchen role in the admin (AppShell with tabs, sidebarModel.ts navLayoutFor and
// navTabs) and the kitchen host (KitchenApp.tsx) show their pages as big tabs in a bar on top, in the kitchen host's
// order and labels, with Abmelden at the right end. The tabs are exactly the views the role may open, nothing more;
// every other role keeps the sidebar. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {mountShell} from './mount-shell.mjs';

const sidebar=await loadModule('../src/sidebarModel.ts');
const roles=await loadModule('../src/roleModel.ts');
const label=b=>b.querySelector('.app-tab-label').textContent.trim();

test('layout: only the kitchen role gets the tab bar; owner, admin, staff, cashier and driver keep the sidebar',()=>{
 assert.equal(sidebar.navLayoutFor('kitchen'),'tabs');
 for(const role of ['owner','admin','staff','cashier','driver',null,undefined])assert.equal(sidebar.navLayoutFor(role),'sidebar',String(role));
});

test('tabs: the kitchen host order and labels for the views of the role; no view of another role, no duplicates',()=>{
 const kitchen=sidebar.navTabs(roles.viewsForRole('kitchen'));
 assert.deepEqual(kitchen.map(t=>t.view),['overview','orders','theke','kitchen','haccp','timeClock']);
 assert.deepEqual(kitchen.map(t=>t.label),['Übersicht','Bestellungen','Theke','Küche','Temperaturen','Stempeluhr']);
 // With a linked staff record the kitchen also keeps "Mein Personalbogen", after the six tabs.
 const own=sidebar.navTabs(roles.viewsForRole('kitchen',{linked:true,open:true}));
 assert.deepEqual(own.map(t=>t.view),['overview','orders','theke','kitchen','haccp','timeClock','myStaffForm']);
 assert.equal(own.at(-1).label,undefined);
 for(const role of roles.ROLES){
  const allowed=roles.viewsForRole(role);
  const tabs=sidebar.navTabs(allowed).map(t=>t.view);
  assert.deepEqual([...tabs].sort(),[...allowed].sort(),role);
  assert.equal(new Set(tabs).size,tabs.length,role);
 }
});

const KITCHEN=['overview','orders','theke','kitchen','haccp','timeClock'];

for(const screen of ['desktop','tablet','phone']){
 test(`admin, kitchen role (${screen}): no sidebar, the six tabs on top, the current one marked, a tap opens the page`,async()=>{
  const page=await mountShell({screen,role:'kitchen',allowed:KITCHEN,current:'kitchen',density:'betrieb',badges:{orders:3}});
  try{
   assert.equal(page.$('.app-sidebar'),null,'sidebar shown for the kitchen role');
   assert.equal(page.$('.app-menu-btn'),null,'no drawer button');
   assert.ok(page.$('.app-shell.app-shell-tabs'),'not the tabs layout');
   const bar=page.$('.app-topbar .app-tabs');
   assert.ok(bar,'tab bar not in the header');
   assert.equal(bar.dataset.contrast,'high');
   const tabs=page.$$('.app-tabs .app-tab');
   assert.deepEqual(tabs.map(label),['Übersicht','Bestellungen','Theke','Küche','Temperaturen','Stempeluhr']);
   assert.deepEqual(page.$$('.app-tab[aria-current="page"]').map(label),['Küche']);
   const orders=tabs.find(b=>label(b)==='Bestellungen');
   assert.equal(orders.querySelector('.nav-badge-alarm')?.textContent,', 3 neu');
   await page.click(orders);
   assert.deepEqual(page.calls.select,['orders']);
   // Business switcher and user menu stay in the header; Abmelden stands at the right end of its line and asks first.
   assert.ok(page.$('.app-topbar .app-ws'),'business missing');
   const signOut=page.$('.app-topbar .app-topbar-line').lastElementChild;
   assert.equal(signOut.tagName,'BUTTON');
   assert.equal(signOut.textContent.trim(),'Abmelden');
   await page.click(signOut);
   assert.equal(page.calls.signOut,0,'signed out without asking');
   const confirm=page.$$('button').filter(b=>b.textContent.trim()==='Abmelden'&&b!==signOut).at(-1);
   assert.ok(confirm,'no confirmation');
   await page.click(confirm);
   assert.equal(page.calls.signOut,1);
   await page.click(page.$('.app-topbar .app-user'));
   assert.ok(page.button('Abmelden'),'sign-out missing in the user menu');
  }finally{await page.done()}
 });
}

test('admin, other roles: the sidebar as before, no tab bar',async()=>{
 for(const role of ['owner','cashier','staff']){
  const page=await mountShell({role,allowed:roles.viewsForRole(role),current:'orders'});
  try{
   assert.ok(page.$('.app-sidebar'),`${role}: sidebar missing`);
   assert.equal(page.$('.app-tabs'),null,`${role}: tab bar shown`);
   assert.equal(page.$('.app-tabs-signout'),null,`${role}: Abmelden outside the user menu`);
  }finally{await page.done()}
 }
});

test('admin, kitchen role: the tabs header that replaces the sidebar header once the role loads is still measured (compact next to the agent panel)',async()=>{
 // The header is 896 px wide at 1280 px with the agent panel open; observe() reports that width for whichever header it watches.
 const saved=globalThis.ResizeObserver;const watched=[];
 globalThis.ResizeObserver=class{constructor(cb){this.cb=cb}observe(el){watched.push(el);el.getBoundingClientRect=()=>({width:el.isConnected?896:0,height:64});this.cb([])}disconnect(){}};
 const page=await mountShell({role:null,allowed:KITCHEN,current:'kitchen'});
 try{
  assert.ok(page.$('.app-sidebar'),'starts with the sidebar while the role loads');
  await page.rerender({role:'kitchen'});
  const header=page.$('.app-topbar.app-topbar-tabs');
  assert.ok(header,'tabs header missing');
  assert.ok(watched.includes(header),'the new header is not measured');
  assert.ok(header.classList.contains('app-topbar-compact'),'the narrow tabs header is not compact');
 }finally{await page.done();globalThis.ResizeObserver=saved}
});
