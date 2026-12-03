// Sign-out in the admin shell (src/AdminShell.tsx): Abmelden sits in the user menu of the sidebar foot (UX v2) and
// opens a confirmation sheet first; Abbrechen leaves the session alone; confirming calls onSignOut. Covers the
// expanded sidebar, the rail and the phone drawer, which share the same user menu. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountShell} from './mount-shell.mjs';

async function openUserMenu(page){
 await page.click(page.$('.app-user'));
 assert.ok(page.$('.user-menu'),'user menu open');
}
const menuSignOut=page=>[...page.$('.user-menu').querySelectorAll('button')].find(b=>b.textContent.trim()==='Abmelden');

test('Abmelden in the user menu opens a confirmation sheet and does not sign out yet',async()=>{
 const page=await mountShell();
 try{
  assert.equal(page.$('[role="dialog"]'),null);
  await openUserMenu(page);
  await page.click(menuSignOut(page));
  assert.equal(page.$('.user-menu'),null,'the menu closes');
  assert.equal(page.$('[role="dialog"] h2')?.textContent,'Wirklich abmelden?');
  assert.equal(page.calls.signOut,0);
 }finally{await page.done()}
});

test('Abbrechen closes the confirmation and leaves the session',async()=>{
 const page=await mountShell();
 try{
  await openUserMenu(page);
  await page.click(menuSignOut(page));
  await page.click(page.button('Abbrechen'));
  assert.equal(page.$('[role="dialog"]'),null);
  assert.equal(page.calls.signOut,0);
 }finally{await page.done()}
});

test('confirming Abmelden in the sheet calls onSignOut',async()=>{
 const page=await mountShell();
 try{
  await openUserMenu(page);
  await page.click(menuSignOut(page));
  const confirm=[...page.$('[role="dialog"]').querySelectorAll('button')].find(b=>b.textContent.trim()==='Abmelden');
  await page.click(confirm);
  assert.equal(page.$('[role="dialog"]'),null);
  assert.equal(page.calls.signOut,1);
 }finally{await page.done()}
});

test('in the rail and in the phone drawer Abmelden also asks first',async()=>{
 for(const options of [{mode:'rail'},{mode:'rail',screen:'phone'}]){
  const page=await mountShell(options);
  try{
   if(options.screen==='phone')await page.click(page.$('.app-menu-btn'));
   await openUserMenu(page);
   await page.click(menuSignOut(page));
   assert.equal(page.$('[role="dialog"] h2')?.textContent,'Wirklich abmelden?',JSON.stringify(options));
   await page.click(page.button('Abbrechen'));
   assert.equal(page.calls.signOut,0);
  }finally{await page.done()}
 }
});
