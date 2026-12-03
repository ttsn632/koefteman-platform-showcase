// Admin quick fixes: German payment labels, prices hidden from the kitchen, cash the driver collects, phone
// navigation (drawer with the sidebar groups), kitchen sidebar and the order-acceptance chip label (no browser, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadModule} from './load-module.mjs';

const load=async file=>{const source=readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'))};
const display=await loadModule('../src/orderDisplay.ts');
const sidebar=await loadModule('../src/sidebarModel.ts');
const acceptance=await load('orderAcceptanceModel.ts');
const roles=await load('roleModel.ts');

test('payment method and status are shown in German, never as raw values',()=>{
 assert.equal(display.paymentMethodLabel('cash'),'Barzahlung');
 assert.equal(display.paymentMethodLabel('stripe'),'Karte / Online');
 assert.equal(display.paymentMethodLabel('paypal'),'PayPal');
 assert.deepEqual(['pending','authorized','paid','failed','refunded'].map(display.paymentStatusLabel),
  ['Offen','Autorisiert','Bezahlt','Fehlgeschlagen','Erstattet']);
});
test('unknown or missing payment values stay readable',()=>{
 assert.equal(display.paymentMethodLabel('klarna'),'klarna');
 assert.equal(display.paymentStatusLabel(null),'—');
 assert.equal(display.paymentMethodLabel(undefined),'—');
});

test('the kitchen role never sees prices, and nobody sees them on the kitchen board',()=>{
 for(const mode of [undefined,'orders','kitchen','delivery'])assert.equal(display.showsPrices('kitchen',mode),false,String(mode));
 for(const role of ['owner','admin','staff','driver']){
  assert.equal(display.showsPrices(role,'kitchen'),false,role);
  assert.equal(display.showsPrices(role,'orders'),true,role);
  assert.equal(display.showsPrices(role,'delivery'),true,role);
  assert.equal(display.showsPrices(role),true,role);
 }
});

test('the driver collects cash only for open cash payments that are ready or on the way',()=>{
 const order=over=>({status:'ready',payment_method:'cash',payment_status:'pending',total_cents:2480,...over});
 assert.equal(display.cashToCollect(order()),2480);
 assert.equal(display.cashToCollect(order({status:'picked_up',payment_status:'authorized'})),2480);
 assert.equal(display.cashToCollect(order({payment_status:'paid'})),null);
 assert.equal(display.cashToCollect(order({payment_method:'paypal'})),null);
 assert.equal(display.cashToCollect(order({status:'delivered'})),null);
 assert.equal(display.cashToCollect(order({status:'cancelled'})),null);
});

test('finishing a cash order with the payment still open asks "Bar kassiert?" first; nothing else does',()=>{
 const order=over=>({status:'ready',order_type:'pickup',payment_method:'cash',payment_status:'pending',total_cents:2150,...over});
 assert.equal(display.asksCashOnComplete(order(),'picked_up'),true);
 assert.equal(display.asksCashOnComplete(order({order_type:'delivery',status:'picked_up'}),'delivered'),true);
 // A delivery leaving with the driver is not finished yet; other steps never ask.
 assert.equal(display.asksCashOnComplete(order({order_type:'delivery'}),'picked_up'),false);
 assert.equal(display.asksCashOnComplete(order({status:'in_preparation'}),'ready'),false);
 assert.equal(display.asksCashOnComplete(order(),'cancelled'),false);
 // Paid, card and online orders finish as before.
 assert.equal(display.asksCashOnComplete(order({payment_status:'paid'}),'picked_up'),false);
 assert.equal(display.asksCashOnComplete(order({payment_method:'card'}),'picked_up'),false);
 assert.equal(display.asksCashOnComplete(order({payment_method:'stripe',payment_status:'authorized'}),'picked_up'),false);
 assert.equal(display.asksCashOnComplete(order({payment_method:'paypal'}),'picked_up'),false);
});

test('phone navigation (UX v2): the drawer shows every view of the role in the sidebar groups',()=>{
 // Each view of the role exactly once, in the order of the groups (Betrieb, Büro, Wachstum, System, Persönlich).
 for(const role of roles.ROLES)assert.deepEqual(sidebar.navGroups(roles.viewsForRole(role)).flatMap(g=>g.views).sort(),[...roles.viewsForRole(role)].sort(),role);
});

test('the sidebar collapses on kitchen and Theke unless opened there; elsewhere the saved choice applies',()=>{
 assert.equal(sidebar.sidebarCollapsedFor('kitchen',false,false),true);
 assert.equal(sidebar.sidebarCollapsedFor('kitchen',true,true),false);
 assert.equal(sidebar.sidebarCollapsedFor('theke',false,false),true);
 assert.equal(sidebar.sidebarCollapsedFor('theke',true,true),false);
 assert.equal(sidebar.sidebarCollapsedFor('orders',false,false),false);
 assert.equal(sidebar.sidebarCollapsedFor('orders',true,true),true);
});

test('order-acceptance chip: short status for the header, with the weekday only on another day',()=>{
 const base={accepting_orders:false,paused_until:null,next_opening_at:null,timezone:'Europe/Berlin'};
 const now=new Date('2026-10-09T12:00:00Z'); // Friday 14:00 in Berlin
 assert.deepEqual(acceptance.orderAcceptanceChipLabel(null),{label:'Bestellannahme …',short:'Annahme …'});
 assert.deepEqual(acceptance.orderAcceptanceChipLabel({...base,accepting_orders:true,state:'open'},now),{label:'Bestellannahme offen',short:'Annahme offen'});
 assert.deepEqual(acceptance.orderAcceptanceChipLabel({...base,state:'paused',paused_until:'2026-10-09T15:30:00Z'},now),{label:'Pausiert bis 17:30',short:'Pause bis 17:30'});
 assert.deepEqual(acceptance.orderAcceptanceChipLabel({...base,state:'paused',paused_until:'2026-10-10T09:00:00Z'},now),{label:'Pausiert bis Sa., 11:00',short:'Pause bis Sa., 11:00'});
 assert.deepEqual(acceptance.orderAcceptanceChipLabel({...base,state:'closed_today'},now),{label:'Heute geschlossen',short:'Heute zu'});
 assert.deepEqual(acceptance.orderAcceptanceChipLabel({...base,state:'closed'},now),{label:'Außerhalb der Öffnungszeiten',short:'Geschlossen'});
});
