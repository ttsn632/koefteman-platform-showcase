// The ⌘K palette (UX v2 "Suchen oder fragen"): scopes and rows per role (src/commandPaletteModel.ts), the command
// intents (src/commandIntent.ts), the reads behind the records (src/commandSearch.ts) and the palette in the mounted
// shell: keyboard, scopes, records from a fixture source, commands, the Wissen scope "Noch nicht aktiv" and ⌘↵ to the
// agent without any call. No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';
import {mountShell,shellModule} from './mount-shell.mjs';

const model=await loadModule('../src/commandPaletteModel.ts');
const intents=await loadModule('../src/commandIntent.ts');
const {paletteSource}=await loadModule('../src/commandSearch.ts');
const {act,createElement:h,useRef,useState}=createRequire(new URL('../package.json',import.meta.url))('react');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

const OWNER_VIEWS=['overview','orders','theke','kitchen','delivery','promotions','customers','products','documents','agents','team','settings'];
const PAGES=[{view:'overview',label:'Übersicht',group:'Betrieb'},{view:'orders',label:'Bestellungen',group:'Betrieb'},{view:'theke',label:'Theke',group:'Betrieb'},
 {view:'kitchen',label:'Küche',group:'Betrieb'},{view:'products',label:'Sortiment',group:'Verwaltung'},{view:'documents',label:'Belege',group:'Verwaltung'},
 {view:'team',label:'Team',group:'System'},{view:'settings',label:'Einstellungen',group:'System'}];
const ORDERS=[
 {id:'o1',order_number:48236,customer_name:'Deniz Kaya',status:'new',order_type:'delivery',channel:'online',total_cents:2450,created_at:'2026-10-31T12:00:00Z'},
 {id:'o2',order_number:48235,customer_name:'Jörg Müller',status:'ready',order_type:'pickup',channel:'counter',total_cents:990,created_at:'2026-10-31T11:50:00Z'},
 {id:'o3',order_number:48234,customer_name:'Deniz Aydın',status:'delivered',order_type:'delivery',channel:'online',total_cents:3100,created_at:'2026-10-31T11:40:00Z'},
 {id:'o4',order_number:48233,customer_name:'Deniz Şahin',status:'cancelled',order_type:'pickup',channel:'phone',total_cents:1200,created_at:'2026-10-31T11:30:00Z'},
 {id:'o5',order_number:48232,customer_name:'Deniz Yılmaz',status:'confirmed',order_type:'pickup',channel:'online',total_cents:800,created_at:'2026-10-31T11:20:00Z'},
];
const PRODUCTS=[{id:'p1',name:'Köfte Teller',price_cents:1290,sku:'KT-01',ean:null},{id:'p2',name:'Ayran 0,25 l',price_cents:250,sku:'AY-25',ean:'4012345678901'}];
const RECEIPTS=[{id:'d1',supplierName:'Getränke Lindner',fileName:'lindner.pdf',documentType:'invoice',documentDate:'2026-10-20',createdAt:'2026-10-21T08:00:00Z',
 totalCents:11900,currency:'EUR',category:'Wareneinkauf',invoiceNumber:'RE-778'}];
const CUSTOMERS=[{customerId:'c1',name:'Deniz Kaya',kind:'account',orders:12,email:'deniz@example.org',phone:null}];
const view=(over={})=>model.paletteView({query:'',scope:'all',access:{role:'owner',allowed:OWNER_VIEWS},pages:PAGES,records:{orders:ORDERS,products:PRODUCTS,receipts:RECEIPTS},...over});
const labels=v=>v.sections.map(s=>s.label);
const titles=(v,label)=>v.sections.find(s=>s.label===label)?.entries.map(e=>e.title);

test('scopes: owners get all seven in v2 order; customers, receipts and Wissen are owner/admin only; the rest follow the views',()=>{
 assert.deepEqual(model.paletteScopes({role:'owner',allowed:OWNER_VIEWS}),['all','knowledge','pages','orders','products','customers','receipts']);
 assert.deepEqual(model.paletteScopes({role:'staff',allowed:['overview','orders','theke','kitchen','delivery','products','notifications']}),['all','pages','orders','products']);
 assert.deepEqual(model.paletteScopes({role:'kitchen',allowed:['overview','orders','theke','kitchen']}),['all','pages','orders']);
 assert.deepEqual(model.paletteScopes({role:'driver',allowed:['overview','delivery']}),['all','pages']);
 assert.deepEqual(Object.values(model.SCOPE_LABELS),['Alles','Wissen','Seiten','Bestellungen','Produkte','Kunden','Belege']);
});

test('empty query: example questions, four pages and the commands of the role (v2 "Aktionen")',()=>{
 const owner=view();
 assert.deepEqual(labels(owner),['Frag dein Unternehmen','Seiten','Aktionen']);
 assert.equal(owner.sections[0].entries.length,4);
 assert.ok(owner.sections[0].entries.every(e=>e.action.kind==='ask'&&e.icon==='sparkles'));
 assert.deepEqual(titles(owner,'Seiten'),['Übersicht','Bestellungen','Theke','Küche']);
 assert.deepEqual(titles(owner,'Aktionen'),['Neues Produkt anlegen','Bestellannahme pausieren','Coupon erstellen','Beleg scannen','Teammitglied einladen']);
 assert.deepEqual(owner.sections[2].entries.map(e=>[e.icon,e.meta,e.action.command,e.action.view]),
  [['plus','Sortiment','newProduct','products'],['pause','Betrieb','pauseAcceptance',null],['promotions','Aktionen','newCoupon','promotions'],
   ['scanReceipt','Belege','scanReceipt','documents'],['invite','Team','inviteMember','team']]);
 assert.equal(owner.answer,false);assert.equal(owner.empty,false);
 const staff=view({access:{role:'staff',allowed:['overview','orders','products']}});
 assert.deepEqual(labels(staff),['Seiten','Aktionen'],'no knowledge examples for staff');
 assert.deepEqual(titles(staff,'Aktionen'),['Bestellannahme pausieren']);
 const kitchen=view({access:{role:'kitchen',allowed:['overview','orders','theke','kitchen']}});
 assert.deepEqual(labels(kitchen),['Seiten'],'kitchen has no command');
 assert.deepEqual(labels(view({scope:'pages'})),['Frag dein Unternehmen','Seiten'],'commands only under "Alles"');
});

test('records: orders by number or name (accents and # ignored), products by name, SKU or EAN, receipts by supplier or number; three each',()=>{
 assert.deepEqual(titles(view({query:'48236'}),'Bestellungen'),['Nr. 48236 · Deniz Kaya']);
 assert.deepEqual(titles(view({query:'#48235'}),'Bestellungen'),['Nr. 48235 · Jörg Müller']);
 assert.deepEqual(titles(view({query:'jorg'}),'Bestellungen'),['Nr. 48235 · Jörg Müller']);
 assert.equal(titles(view({query:'deniz'}),'Bestellungen').length,3,'at most three hits per list');
 const order=view({query:'48236'}).sections.find(s=>s.label==='Bestellungen').entries[0];
 assert.equal(order.meta,'Neu · Lieferung · 24,50 €');
 assert.deepEqual(order.action,{kind:'order',id:'o1'});
 assert.deepEqual(titles(view({query:'kofte'}),'Produkte'),['Köfte Teller']);
 assert.deepEqual(titles(view({query:'AY-25'}),'Produkte'),['Ayran 0,25 l']);
 assert.deepEqual(titles(view({query:'4012345'}),'Produkte'),['Ayran 0,25 l']);
 assert.equal(view({query:'kofte'}).sections.find(s=>s.label==='Produkte').entries[0].meta,'12,90 € · KT-01');
 assert.deepEqual(titles(view({query:'lindner'}),'Belege'),['Rechnung · Getränke Lindner']);
 assert.deepEqual(titles(view({query:'RE-778'}),'Belege'),['Rechnung · Getränke Lindner']);
 assert.match(view({query:'lindner'}).sections.find(s=>s.label==='Belege').entries[0].meta,/Wareneinkauf · 119,00\s€/);
 assert.deepEqual(titles(view({query:'team'}),'Seiten'),['Team']);
 assert.deepEqual(labels(view({query:'48236',scope:'products'})),[],'a scope shows only its list');
});

test('records stay inside the role: staff never sees customers or receipts, even if a list was handed in',()=>{
 const records={orders:ORDERS,products:PRODUCTS,receipts:RECEIPTS,customers:CUSTOMERS};
 const owner=view({query:'deniz',records});
 assert.deepEqual(labels(owner),['Bestellungen','Kunden']);
 assert.deepEqual(owner.sections[1].entries.map(e=>[e.title,e.meta]),[['Deniz Kaya','12 Bestellungen · Kundenkonto']]);
 const staff=view({query:'deniz',records,access:{role:'staff',allowed:['overview','orders','products','documents','customers']}});
 assert.deepEqual(labels(staff),['Bestellungen']);
 assert.deepEqual(labels(view({query:'lindner',records,access:{role:'staff',allowed:['documents']}})),[]);
});

test('questions: the answer card ("Noch nicht aktiv") for owners and admins, the Wissen scope always asks; nothing found otherwise',()=>{
 for(const q of ['Welche Produkte enthalten Milch?','wann können wir kündigen','Umsatz letzte Woche?'])assert.equal(model.isQuestion(q),true,q);
 for(const q of ['48236','Deniz','Köfte Teller'])assert.equal(model.isQuestion(q),false,q);
 const asked=view({query:'Welche Produkte enthalten Milch?'});
 assert.equal(asked.answer,true);assert.equal(asked.question,true);assert.equal(asked.empty,false);
 const knowledge=view({query:'Milch',scope:'knowledge'});
 assert.equal(knowledge.answer,true);assert.deepEqual(labels(knowledge),[],'Wissen shows only the answer');
 const staffAsks=view({query:'Milch?',access:{role:'staff',allowed:['orders']}});
 assert.equal(staffAsks.answer,false);assert.equal(staffAsks.question,false,'no sparkles without the Wissen scope');
 const none=view({query:'zzz'});
 assert.equal(none.empty,true);assert.equal(none.answer,false);
 assert.equal(view({scope:'customers',access:{role:'staff',allowed:['orders']}}).scopes.includes('customers'),false);
});

test('prices follow showsPrices: no money in order, product or receipt rows for the kitchen role or on the kitchen board',()=>{
 const metas=v=>v.sections.flatMap(s=>s.entries.map(e=>e.meta));
 const kitchen=view({query:'48236',access:{role:'kitchen',allowed:['overview','orders','theke','kitchen']}});
 assert.deepEqual(metas(kitchen),['Neu · Lieferung']);
 const board={role:'owner',allowed:OWNER_VIEWS,mode:'kitchen'};
 assert.deepEqual(metas(view({query:'48236',access:board})),['Neu · Lieferung']);
 assert.deepEqual(metas(view({query:'kofte',access:board})),['KT-01']);
 assert.doesNotMatch(metas(view({query:'lindner',access:board})).join(),/€/);
 assert.match(metas(view({query:'lindner'})).join(),/€/,'elsewhere managers still see amounts');
});

test('intents: a command waits for the page that handles it, only once, and lapses after ten seconds',()=>{
 intents.requestIntent('newProduct',1000);
 assert.equal(intents.peekIntent('newProduct',1500),true);
 assert.equal(intents.takeIntent('newCoupon',1500),false);
 assert.equal(intents.takeIntent('newProduct',1500),true);
 assert.equal(intents.takeIntent('newProduct',1600),false,'taken once');
 intents.requestIntent('scanReceipt',2000);
 assert.equal(intents.takeIntent('scanReceipt',12001),false,'lapsed');
 assert.equal(intents.peekIntent('scanReceipt',2001),false,'and gone');
});

// A Supabase stand-in that records every read and answers from fixtures.
function fakeDb({fail=[]}={}){
 const calls=[];
 const answer=(name,data)=>Promise.resolve(fail.includes(name)?{data:null,error:{message:'refused'}}:{data,error:null});
 const query=(table,columns)=>{const q={eq:(c,v)=>{calls.push(['eq',table,c,v]);return q},order:()=>q,limit:n=>{calls.push(['limit',table,n]);return q},
  then:(ok,ko)=>answer(table,table==='orders'?ORDERS:PRODUCTS.map(({sku,ean,...p})=>({...p,price_cents:p.id==='p1'?1206:p.price_cents,selling_price_gross_cents:p.id==='p1'?1290:null}))).then(ok,ko)};calls.push(['select',table,columns]);return q};
 return {calls,from:table=>({select:columns=>query(table,columns)}),
  rpc:(name,args)=>{calls.push(['rpc',name,args]);if(name==='list_orders_v1')return {select:columns=>query('orders',columns)};return answer(name,name==='list_accounting_documents_v1'?{documents:RECEIPTS,counts:{}}
   :name==='product_internal_fields_v1'?[{product_id:'p1',sku:'KT-01',ean:null}]:{customers:[{...CUSTOMERS[0],revenueCents:0,firstOrderAt:null,lastOrderAt:null,registeredAt:null,newsletter:null}],counts:{}})}};
}

test('reads: owners load orders, products with SKU, receipts and search customers (three rows); staff only what their pages read',async()=>{
 const db=fakeDb();
 const owner=paletteSource(db,'t1','owner',OWNER_VIEWS);
 const {records,failed}=await owner.loadRecords();
 assert.deepEqual(failed,[]);
 assert.deepEqual(records.orders.map(o=>o.id),['o1','o2','o3','o4','o5']);
 assert.deepEqual(records.products.map(p=>[p.name,p.sku]),[['Köfte Teller','KT-01'],['Ayran 0,25 l',null]]);
 assert.deepEqual(records.products.map(p=>p.price_cents),[1290,250],'the gross selling price where set (price_cents is then the net), else price_cents');
 assert.ok(db.calls.some(c=>c[0]==='select'&&c[1]==='products'&&c[2]==='id,name,price_cents,selling_price_gross_cents'));
 assert.deepEqual(records.receipts.map(d=>d.id),['d1']);
 assert.ok(db.calls.some(c=>c[0]==='select'&&c[1]==='orders'&&c[2]==='id,order_number,customer_name,status,order_type,channel,total_cents,created_at'));
 assert.ok(db.calls.some(c=>c[0]==='rpc'&&c[1]==='list_orders_v1'&&c[2].p_tenant_id==='t1'&&c[2].p_limit===150),'orders through list_orders_v1 (masked in the Vorführ-Modus)');
 assert.ok(db.calls.filter(c=>c[0]==='eq').every(c=>c[2]==='tenant_id'&&c[3]==='t1'));
 const hits=await owner.searchCustomers(' Deniz ');
 assert.deepEqual(hits.map(c=>c.name),['Deniz Kaya']);
 const search=db.calls.find(c=>c[1]==='list_customers_v1')[2];
 assert.equal(search.p_search,'Deniz');assert.equal(search.p_limit,3);assert.equal(search.p_source,'admin_ui');
 const staffDb=fakeDb();
 const staff=paletteSource(staffDb,'t1','staff',['overview','orders','products']);
 await staff.loadRecords();
 assert.equal(staff.searchCustomers,undefined);
 assert.deepEqual(staffDb.calls.filter(c=>c[0]==='rpc'&&c[1]!=='list_orders_v1'),[],'no internal fields, receipts or customers for staff');
 const failing=await paletteSource(fakeDb({fail:['list_accounting_documents_v1']}),'t1','owner',OWNER_VIEWS).loadRecords();
 assert.deepEqual(failing.failed,['Belege']);
 assert.equal(failing.records.orders.length,5,'the other lists still load');
});

// The palette in the mounted shell, with a fixture source that counts its calls.
function fixtureSource(){
 const calls={load:0,customers:[]};
 return {calls,source:{loadRecords:async()=>{calls.load+=1;return{records:{orders:ORDERS,products:PRODUCTS,receipts:RECEIPTS},failed:[]}},
  searchCustomers:async q=>{calls.customers.push(q);return CUSTOMERS}}};
}
async function typeInto(page,value){
 const input=page.$('.cmdk input');
 const setter=Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set;
 await act(async()=>{setter.call(input,value);input.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
}
async function press(page,init){
 await act(async()=>{page.$('.cmdk input').dispatchEvent(new page.win.KeyboardEvent('keydown',{bubbles:true,cancelable:true,...init}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
}
const rows=page=>page.$$('.cmdk [role="option"]').map(r=>text(r.querySelector('.cmd-t')));
const highlighted=page=>text(page.$('.cmdk [role="option"][aria-selected="true"] .cmd-t'));
const OWNER_SHELL={allowed:['overview','orders','products','customers','documents','promotions','agents','team','settings']};

test('palette: glass dialog with field, scopes, groups and the v2 footer; ↑↓ move, ↵ opens a page',async()=>{
 const {source,calls}=fixtureSource();
 const page=await mountShell({...OWNER_SHELL,search:source});
 try{
  await page.click(page.$('.app-search'));
  assert.equal(calls.load,1,'records are read when the palette opens');
  assert.equal(page.$('.cmdk input').placeholder,'Suchen oder eine Frage stellen …');
  assert.equal(page.$('.cmdk input').getAttribute('role'),'combobox');
  assert.deepEqual(page.$$('.cmd-scope button').map(text),['Alles','Wissen','Seiten','Bestellungen','Produkte','Kunden','Belege']);
  assert.equal(page.$('.cmd-scope button[aria-pressed="true"]').textContent,'Alles');
  assert.deepEqual(page.$$('.cmd-gh').map(text),['Frag dein Unternehmen','Seiten','Aktionen']);
  assert.deepEqual(page.$$('.cmd-f > span').map(text),['↑↓ wählen','↵ öffnen','⌘↵ an Agent','Suche nur in Köfteman-Daten']);
  assert.equal(highlighted(page),'Wie viel Umsatz hatten wir letzte Woche mit Lieferungen?');
  await typeInto(page,'sortiment');
  assert.deepEqual(rows(page),['Sortiment']);
  assert.equal(highlighted(page),'Sortiment');
  await press(page,{key:'Enter'});
  assert.deepEqual(page.calls.select,['products']);
  assert.equal(page.$('.cmdk'),null,'choosing closes the palette');
  // The field is empty from the very first frame of a reopen (keys typed right after ⌘K must not land after the old query).
  const seen=[];
  const onFocus=e=>{if(e.target.matches?.('.cmdk input'))seen.push(e.target.value)};
  page.$('.app-search').ownerDocument.addEventListener('focusin',onFocus,true);
  await page.click(page.$('.app-search'));
  page.$('.app-search').ownerDocument.removeEventListener('focusin',onFocus,true);
  assert.deepEqual(seen,[''],'no stale query when the field takes focus on reopen');
  assert.equal(page.$('.cmdk input').value,'','a fresh palette on every open');
  await press(page,{key:'ArrowDown'});await press(page,{key:'ArrowDown'});await press(page,{key:'ArrowUp'});
  assert.equal(highlighted(page),'Welche Produkte enthalten Milch?');
  await press(page,{key:'Escape'});
  assert.equal(page.$('.cmdk'),null);
 }finally{await page.done()}
});

test('palette: records from the source; an order opens on Bestellungen; customers are searched as you type',async()=>{
 const {source,calls}=fixtureSource();
 const opened=[];
 const page=await mountShell({...OWNER_SHELL,search:source,onOpenOrder:id=>opened.push(id)});
 try{
  await page.click(page.$('.app-search'));
  await typeInto(page,'Deniz Kaya');
  await act(()=>new Promise(resolve=>setTimeout(resolve,350)));
  assert.deepEqual(page.$$('.cmd-gh').map(text),['Bestellungen','Kunden']);
  assert.deepEqual(calls.customers,['Deniz Kaya']);
  assert.deepEqual(rows(page),['Nr. 48236 · Deniz Kaya','Deniz Kaya']);
  await page.click(page.$$('.cmdk [role="option"]')[0]);
  assert.deepEqual(opened,['o1']);
  await page.click(page.$('.app-search'));
  await page.click(page.$$('.cmd-scope button').find(b=>text(b)==='Belege'));
  await typeInto(page,'lindner');
  assert.deepEqual(rows(page),['Rechnung · Getränke Lindner']);
  await typeInto(page,'zzz');
  assert.equal(text(page.$('.cmdk .empty-state strong')),'Nichts gefunden');
 }finally{await page.done()}
});

test('palette: commands open their page; "Bestellannahme pausieren" stays on the page',async()=>{
 const {source}=fixtureSource();
 const page=await mountShell({...OWNER_SHELL,search:source});
 try{
  await page.click(page.$('.app-search'));
  await page.click(page.$$('.cmdk [role="option"]').find(r=>text(r.querySelector('.cmd-t'))==='Neues Produkt anlegen'));
  assert.deepEqual(page.calls.select,['products']);
  await page.click(page.$('.app-search'));
  await page.click(page.$$('.cmdk [role="option"]').find(r=>text(r.querySelector('.cmd-t'))==='Teammitglied einladen'));
  await page.click(page.$('.app-search'));
  await page.click(page.$$('.cmdk [role="option"]').find(r=>text(r.querySelector('.cmd-t'))==='Bestellannahme pausieren'));
  assert.deepEqual(page.calls.select,['products','team']);
  assert.equal(page.$('.cmdk'),null);
 }finally{await page.done()}
});

test('palette: a command whose target focuses while the palette closes keeps that focus (Team: "Teammitglied einladen")',async()=>{
 const {useCommandIntent}=await shellModule('commandIntent');
 const Team=()=>{const field=useRef(null);useCommandIntent('inviteMember',()=>field.current?.focus());return h('input',{ref:field,className:'invite-field','aria-label':'E-Mail'})};
 const {source}=fixtureSource();
 const page=await mountShell({...OWNER_SHELL,current:'team',search:source,children:h(Team)});
 try{
  const opener=page.$('.app-search');
  opener.focus();
  await page.click(opener);
  while(highlighted(page)!=='Teammitglied einladen')await press(page,{key:'ArrowDown'});
  await press(page,{key:'Enter'});
  assert.equal(page.$('.cmdk'),null);
  assert.equal(page.doc.activeElement,page.$('.invite-field'),'↵: the invite field keeps the focus');
  opener.focus();
  await page.click(opener);
  await page.click(page.$$('.cmdk [role="option"]').find(r=>text(r.querySelector('.cmd-t'))==='Teammitglied einladen'));
  assert.equal(page.doc.activeElement,page.$('.invite-field'),'click: the invite field keeps the focus');
  opener.focus();
  await page.click(opener);
  await press(page,{key:'Escape'});
  assert.equal(page.doc.activeElement,opener,'closing without a command gives focus back to the opener');
 }finally{await page.done()}
});

test('palette: Wissen is built as in v2 but "Noch nicht aktiv"; ⌘↵ and "Im Agent weiterfragen" only open the inactive agent panel',async()=>{
 const {source,calls}=fixtureSource();
 const page=await mountShell({...OWNER_SHELL,search:source});
 try{
  await page.click(page.$('.app-search'));
  page.doc.activeElement.blur(); // a real mouse click on a row moves focus to <body>
  await page.click(page.$$('.cmdk [role="option"]').find(r=>text(r.querySelector('.cmd-t'))==='Welche Produkte enthalten Milch?'));
  assert.equal(page.$('.cmdk input').value,'Welche Produkte enthalten Milch?','an example only fills the field');
  assert.equal(page.doc.activeElement,page.$('.cmdk input'),'and focus is back in the field, so ⌘↵ works');
  assert.equal(page.$('.cmd-scope button[aria-pressed="true"]').textContent,'Wissen');
  const card=page.$('.cmd-answer');
  assert.equal(text(card.querySelector('.cmd-answer-head strong')),'Antwort aus deinen Unternehmensdaten');
  assert.equal(text(card.querySelector('.cmd-answer-head .badge')),'Noch nicht aktiv');
  assert.match(text(card),/Bis dahin verlässt keine Frage das System\./);
  assert.match(text(card.querySelector('.btn')),/Im Agent weiterfragen/);
  await act(async()=>{page.doc.activeElement.dispatchEvent(new page.win.KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true,cancelable:true}))});
  await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
  assert.equal(page.$('.cmdk'),null);
  assert.match(text(page.$('.agent-panel')),/Noch nicht aktiv/);
  assert.deepEqual(calls.customers,[],'a question is not searched');
  assert.equal(calls.load,1,'and nothing else is read or sent');
 }finally{await page.done()}
});

test('palette: Esc over the floating agent panel (iPad) closes only the palette, the panel underneath stays open',async()=>{
 const {source}=fixtureSource();
 const page=await mountShell({...OWNER_SHELL,screen:'tablet',search:source});
 try{
  await page.key({key:'j',metaKey:true});
  assert.ok(page.$('.agent-panel'),'agent panel open');
  await page.key({key:'k',metaKey:true});
  assert.ok(page.$('.cmdk'),'palette open over the panel');
  await press(page,{key:'Escape'});
  assert.equal(page.$('.cmdk'),null);
  assert.ok(page.$('.agent-panel'),'the panel underneath is not closed');
  await page.key({key:'k',metaKey:true});
  await typeInto(page,'Welche Produkte enthalten Milch?');
  await page.click(page.$('.cmd-answer'));
  page.doc.activeElement.blur();
  assert.equal(page.doc.activeElement,page.doc.body,'focus left the palette');
  await page.key({key:'Escape'});
  assert.equal(page.$('.cmdk'),null,'Esc on the document closes the palette');
  assert.ok(page.$('.agent-panel'),'and still not the panel underneath');
  await page.key({key:'Escape'});
  assert.equal(page.$('.agent-panel'),null,'a second Esc closes the panel');
 }finally{await page.done()}
});

test('palette: a click inside the palette leaves the Bestellannahme popover underneath open',async()=>{
 const {source}=fixtureSource();
 const {default:TopbarPopover}=await shellModule('TopbarPopover');
 const status=h(TopbarPopover,{intent:'pauseAcceptance',chipClassName:'acceptance-chip',label:'Offen',panelLabel:'Bestellannahme'},h('p',null,'Annahme läuft'));
 const page=await mountShell({...OWNER_SHELL,search:source,status});
 const panel=()=>page.$$('[role="region"]').find(r=>r.getAttribute('aria-label')==='Bestellannahme')??null;
 const press=async el=>{await act(async()=>{el.dispatchEvent(new page.win.MouseEvent('pointerdown',{bubbles:true}))});await page.click(el)};
 try{
  await page.click(page.$('.acceptance-chip'));
  assert.ok(panel(),'Bestellannahme popover open');
  await page.key({key:'k',metaKey:true});
  assert.ok(page.$('.cmdk'),'palette open over the popover');
  await press(page.$('.cmdk input'));
  await press(page.$$('.cmd-scope button')[2]);
  assert.ok(page.$('.cmdk'),'palette still open');
  assert.ok(panel(),'the popover underneath is not closed');
  await page.key({key:'Escape'});
  assert.equal(page.$('.cmdk'),null);
  assert.ok(panel(),'Esc closes only the palette');
 }finally{await page.done()}
});

test('palette: Esc over an open Sheet (Tastenkürzel) closes only the palette, also with focus on the document; a second Esc closes the Sheet',async()=>{
 const {source}=fixtureSource();
 const page=await mountShell({...OWNER_SHELL,search:source});
 const sheet=()=>page.$$('[role="dialog"]').find(d=>text(d.querySelector('h2'))==='Tastenkürzel')??null;
 try{
  await page.click(page.$('.app-user'));
  await page.click(page.$$('.user-menu .menu-item').find(b=>text(b)==='Tastenkürzel'));
  assert.ok(sheet(),'Tastenkürzel sheet open');
  await page.key({key:'k',metaKey:true});
  assert.ok(page.$('.cmdk'),'palette open over the sheet');
  await press(page,{key:'Escape'});
  assert.equal(page.$('.cmdk'),null);
  assert.ok(sheet(),'Esc in the field leaves the sheet open');
  await page.key({key:'k',metaKey:true});
  await typeInto(page,'Welche Produkte enthalten Milch?');
  await page.click(page.$('.cmd-answer'));
  page.doc.activeElement.blur();
  assert.equal(page.doc.activeElement,page.doc.body,'focus left the palette');
  await page.key({key:'Escape'});
  assert.equal(page.$('.cmdk'),null,'Esc on the document closes the palette');
  assert.ok(sheet(),'and not the sheet underneath');
  await page.key({key:'Escape'});
  assert.equal(sheet(),null,'a second Esc closes the sheet');
 }finally{await page.done()}
});

test('palette: leaving the page over an edit dialog with unsaved changes asks "Änderungen verwerfen?" first; Weiter bearbeiten keeps the edits',async()=>{
 const {default:Sheet}=await shellModule('ui/Sheet');
 const Editor=()=>{const [open,setOpen]=useState(true);const [name,setName]=useState('Köfte Teller');
  return h(Sheet,{open,onClose:()=>setOpen(false),title:'Produkt bearbeiten',dirty:name!=='Köfte Teller'},
   h('input',{className:'edit-name','aria-label':'Name',value:name,onChange:e=>setName(e.target.value)}))};
 const {source}=fixtureSource();
 const page=await mountShell({...OWNER_SHELL,current:'products',search:source,children:h(Editor)});
 const editName=async value=>{const input=page.$('.edit-name');const setter=Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set;
  await act(async()=>{setter.call(input,value);input.dispatchEvent(new page.win.Event('input',{bubbles:true}))});};
 const prompt=()=>text(page.$('.sheet-discard strong'));
 const toOrders=async()=>{await page.key({key:'k',metaKey:true});await typeInto(page,'bestellungen');await press(page,{key:'Enter'});};
 try{
  await editName('Köfte Teller XL');
  await page.click(page.$('.app-search'));
  await page.click(page.$$('.cmdk [role="option"]').find(r=>text(r.querySelector('.cmd-t'))==='Bestellannahme pausieren'));
  assert.equal(page.$('.sheet-discard'),null,'a command that stays on the page does not ask');
  await toOrders();
  assert.equal(page.$('.cmdk'),null);
  assert.equal(prompt(),'Änderungen verwerfen?');
  assert.deepEqual(page.calls.select,[],'nothing navigates before the answer');
  await page.click(page.button('Weiter bearbeiten'));
  assert.equal(page.$('.sheet-discard'),null);
  assert.equal(page.$('.edit-name').value,'Köfte Teller XL','the edits stay');
  assert.deepEqual(page.calls.select,[]);
  await page.click(page.$('.sheet [aria-label="Schließen"]'));
  await page.click(page.button('Weiter bearbeiten'));
  assert.deepEqual(page.calls.select,[],'a later close of the dialog does not run the dropped navigation');
  await toOrders();
  await page.click(page.button('Verwerfen'));
  assert.equal(page.$('.edit-name'),null,'the dialog closes');
  assert.deepEqual(page.calls.select,['orders'],'and then the page changes');
 }finally{await page.done()}
});

test('palette: staff get pages, orders and products, no Wissen; on phones a full-screen sheet with "Abbrechen"',async()=>{
 const {source}=fixtureSource();
 const page=await mountShell({screen:'phone',role:'staff',allowed:['overview','orders','products'],search:source});
 try{
  await page.click(page.$('.app-topbar .app-search'));
  assert.deepEqual(page.$$('.cmd-scope button').map(text),['Alles','Seiten','Bestellungen','Produkte']);
  assert.deepEqual(page.$$('.cmd-gh').map(text),['Seiten','Aktionen']);
  assert.ok(page.$('.cmd-esc .cmd-cancel'),'a visible way out without an Escape key');
  await typeInto(page,'Wie viel Umsatz?');
  assert.equal(page.$('.cmd-answer'),null,'no knowledge card for staff');
  await page.click(page.$('.cmd-esc'));
  assert.equal(page.$('.cmdk'),null);
 }finally{await page.done()}
});
