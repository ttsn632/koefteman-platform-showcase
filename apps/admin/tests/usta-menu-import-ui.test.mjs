// Usta in Sortiment S3 in the admin: the attach button of the agent panel sends the menu as a photo or PDF (with the
// composer's text as a note) to /api/agent/sortiment/import (src/useKitchenAgent.ts attach, src/ui/AgentPanel.tsx,
// src/sortimentAgentModel.ts); the answer is the same draft table as S2. Only Usta in Sortiment offers it; a file still over
// 10 MB after a photo is scaled down is refused in the browser; the chat keeps only the file's name. jsdom with a mocked Worker; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const sm=await srcModule('sortimentAgentModel.ts');
const AgentPanel=(await loadModule('../src/ui/AgentPanel.tsx')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000003';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const reply={answer:'Ich habe deine Speisekarte gelesen.',draft:true,dropped:[],questions:['Nicht sicher lesbar: Lahmacun: Preis verdeckt – bitte prüfen und mir den Eintrag als Text schreiben.'],
 proposals:[{id:'c0000000-0000-4000-8000-000000000001',kind:'category.create',batchId:BATCH,payload:{name:'Grill'},before:null},
  {id:'c0000000-0000-4000-8000-000000000002',kind:'product.create',batchId:BATCH,payload:{name:'Adana Teller',priceCents:1450,taxRate:7,categoryName:'Grill',isAvailable:true},before:null}]};

async function mount(answer=()=>json(reply)){
 const requests=[];const original=globalThis.fetch;
 let release;const gate=new Promise(r=>{release=r});
 globalThis.fetch=async(url,init={})=>{
  requests.push({url:String(url),headers:init.headers,body:init.body});
  if(String(url)==='/api/agent/kitchen/status'||String(url)==='/api/agent/sortiment/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/import'){await gate;return answer()}
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},rpc:async()=>({data:null,error:null})};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,'owner',undefined,'products');return null}
 const page=await mountFunction(Harness,{db});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,release,settle,
  async run(fn){await act(async()=>{fn(ref.session)});await settle()},
  async until(check){for(let i=0;i<80&&!check();i++)await settle()},
  async done(){release();await page.done();globalThis.fetch=original}};
}

test('session: the file goes as multipart with the note under the person\'s login; the chat shows its name; the longer busy line; the answer is the draft table',async()=>{
 const t=await mount();
 try{
  assert.equal(t.ref.session.agent,'sortiment');
  await t.run(s=>s.attach(new File([new Uint8Array([0x25,0x50,0x44,0x46])],'Neue Karte.pdf',{type:'application/pdf'}),'  Das ist die komplette neue Karte  '));
  assert.equal(t.ref.session.busy,true);assert.equal(t.ref.session.importing,true,'its own busy line while the menu is read');
  const user=t.ref.session.messages.find(m=>m.kind==='user');
  assert.equal(user.text,'📎 Neue Karte.pdf\nDas ist die komplette neue Karte');
  await t.until(()=>t.requests.some(r=>r.url==='/api/agent/sortiment/import'));
  const req=t.requests.find(r=>r.url==='/api/agent/sortiment/import');
  assert.equal(req.headers.authorization,'Bearer person-jwt');
  assert.ok(req.body instanceof FormData,'multipart, the browser sets the boundary');
  assert.equal(req.headers['content-type'],undefined);
  assert.equal(req.body.get('tenantId'),TENANT);assert.equal(req.body.get('source'),'ai');
  assert.equal(req.body.get('note'),'Das ist die komplette neue Karte');
  assert.equal(req.body.get('file').name,'Neue Karte.pdf');
  t.release();
  await t.until(()=>t.ref.session.messages.some(m=>m.kind==='draft'));
  const draft=t.ref.session.messages.find(m=>m.kind==='draft');
  assert.equal(draft.draft.cardIds.length,2);
  assert.deepEqual(draft.draft.questions,reply.questions,'what could not be read stands above the table');
  assert.equal(t.ref.session.busy,false);assert.equal(t.ref.session.importing,false);
  assert.ok(!JSON.stringify(t.ref.session.messages).includes('JVBE'),'the file itself is kept nowhere in the chat');
 }finally{await t.done()}
});

test('session: a refusal of the Worker is said; a file over 10 MB never leaves the browser',async()=>{
 const t=await mount(()=>json({error:'Tagesbudget erreicht: Das KI-Tagesbudget für Usta ist für heute aufgebraucht. Usta antwortet morgen wieder.',code:'daily_budget_exhausted'},429));
 try{
  t.release();
  const big=new File([new Uint8Array(sm.MENU_FILE_MAX_BYTES+1)],'karte.pdf',{type:'application/pdf'});
  await t.run(s=>s.attach(big,''));
  assert.ok(!t.requests.some(r=>r.url==='/api/agent/sortiment/import'));
  assert.equal(t.ref.session.messages.at(-1).text,sm.MENU_FILE_TOO_LARGE);
  await t.run(s=>s.attach(new File([new Uint8Array([0xff,0xd8,0xff])],'karte.jpg',{type:'image/jpeg'}),''));
  await t.until(()=>/Tagesbudget erreicht/.test(t.ref.session.messages.at(-1).text));
  assert.equal(t.ref.session.messages.at(-2).text,'📎 karte.jpg');
  assert.equal(t.ref.session.busy,false);
 }finally{await t.done()}
});

test('session: a phone photo over 10 MB is scaled down first and sent, not refused',async()=>{
 const t=await mount();
 const proto=document.defaultView.HTMLCanvasElement.prototype;
 const saved={Image:globalThis.Image,createObjectURL:URL.createObjectURL,revokeObjectURL:URL.revokeObjectURL,getContext:proto.getContext,toBlob:proto.toBlob};
 globalThis.Image=class{constructor(){this.naturalWidth=8000;this.naturalHeight=6000}set src(v){queueMicrotask(()=>this.onload())}};
 URL.createObjectURL=()=>'blob:menu';URL.revokeObjectURL=()=>{};
 proto.getContext=()=>({drawImage(){}});
 proto.toBlob=function(cb,type){cb(new Blob([new Uint8Array(1024)],{type}))};
 try{
  const big=new File([new Uint8Array(sm.MENU_FILE_MAX_BYTES+1)],'karte.jpeg',{type:'image/jpeg'});
  const before=t.ref.session.messages.length;
  await t.run(s=>s.attach(big,''));
  await t.until(()=>t.requests.some(r=>r.url==='/api/agent/sortiment/import'));
  const sent=t.requests.find(r=>r.url==='/api/agent/sortiment/import').body.get('file');
  assert.equal(sent.name,'karte.jpg');assert.equal(sent.size,1024);
  assert.ok(!t.ref.session.messages.slice(before).some(m=>m.text===sm.MENU_FILE_TOO_LARGE));
  t.release();
  await t.until(()=>t.ref.session.messages.some(m=>m.kind==='draft'));
 }finally{globalThis.Image=saved.Image;URL.createObjectURL=saved.createObjectURL;URL.revokeObjectURL=saved.revokeObjectURL;proto.getContext=saved.getContext;proto.toBlob=saved.toBlob;await t.done()}
});

test('panel: the attach button is live only with onAttach (Usta in Sortiment), with its label and the picker for photo, PDF and Word',()=>{
 const live=onAttach=>({name:'Usta',status:'Bereit · Sortiment',emptyText:'',footer:'',placeholder:'',busyText:'',busy:false,
  onSend(){},onApprove(){},onReject(){},onNewChat(){},...(onAttach?{onAttach,attachAccept:sm.MENU_FILE_ACCEPT,attachLabel:sm.MENU_FILE_ATTACH}:{})});
 const render=agent=>new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(AgentPanel,{mode:'column',open:true,onClose(){},label:'Sortiment',prompts:[],active:true,live:agent}))}</body>`).window.document;
 const sortiment=render(live(()=>{}));
 const button=sortiment.querySelector(`button[aria-label="${sm.MENU_FILE_ATTACH}"]`);
 assert.ok(button,'labelled for the menu');assert.equal(button.disabled,false);
 const input=sortiment.querySelector('input[type="file"]');
 assert.equal(input.getAttribute('accept'),'image/jpeg,image/png,image/webp,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document');
 const orders=render(live());
 assert.equal(orders.querySelector('button[aria-label="Datei anhängen"]').disabled,true,'Usta in the orders takes no files');
 assert.equal(orders.querySelector('input[type="file"]'),null);
 const busy=render({...live(()=>{}),busy:true});
 assert.equal(busy.querySelector(`button[aria-label="${sm.MENU_FILE_ATTACH}"]`).disabled,true,'not while Usta answers');
 assert.equal(sm.menuFileMessage('a\u0000b.jpg',''),'📎 a b.jpg');
});
