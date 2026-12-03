// New-order chime unlock and re-lock, incl. iPadOS home-screen (standalone) web apps (apps/admin/src/alertSound.ts).
// Runs the module against a fake browser: AudioContext, document/window events, navigator.audioSession.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const source=readFileSync(new URL('../src/alertSound.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
let loads=0;

class Target{
 constructor(){this.l={}}
 addEventListener(t,f){(this.l[t]??=new Set()).add(f)}
 removeEventListener(t,f){this.l[t]?.delete(f)}
 dispatch(t,e={}){[...(this.l[t]??[])].forEach(f=>f(e))}
 count(){return Object.values(this.l).reduce((n,s)=>n+s.size,0)}
}

// Fresh module plus fake browser per test; the module keeps its context in module state.
async function setup({standalone=false,displayMode=null,resumeRejects=0,resumeHangs=0,audioSession=true,hasAudio=true}={}){
 const contexts=[];let rejects=resumeRejects,hangs=resumeHangs;
 class FakeContext{
  constructor(){this.state='suspended';this.currentTime=0;this.closed=false;this.chimes=0;this.oscillators=0;this.destination={};contexts.push(this)}
  async resume(){this.resumes=(this.resumes??0)+1;if(hangs>0){hangs--;return new Promise(()=>{})}if(rejects>0){rejects--;throw new Error('InvalidStateError: Failed to start the audio device')}if(!this.closed)this.setState('running')}
  async close(){this.closed=true;this.state='closed'}
  setState(s){this.state=s;this.onstatechange?.()}
  createOscillator(){this.oscillators++;const node={type:'',frequency:{value:0},connect:g=>g,start(){},stop(){}};return node}
  createGain(){const param={setValueAtTime(){},exponentialRampToValueAtTime(){}};return {gain:param,connect:d=>d}}
 }
 const document=new Target();document.visibilityState='visible';
 const window=new Target();if(hasAudio)window.AudioContext=FakeContext;
 window.matchMedia=q=>({matches:(displayMode??(standalone?'standalone':'browser'))===q.match(/display-mode: (\w+)/)?.[1]});
 const navigator={vibrate(){}};if(standalone)navigator.standalone=true;if(audioSession)navigator.audioSession={type:'auto'};
 Object.assign(globalThis,{window,document});Object.defineProperty(globalThis,'navigator',{value:navigator,configurable:true,writable:true});
 const S=await import('data:text/javascript;base64,'+Buffer.from(js+`\n//${++loads}`).toString('base64'));
 const hide=()=>{document.visibilityState='hidden';document.dispatch('visibilitychange')};
 const show=()=>{document.visibilityState='visible';document.dispatch('visibilitychange')};
 const tap=async()=>{document.dispatch('touchend');document.dispatch('click');await flush()};
 return {S,contexts,document,window,navigator,hide,show,tap};
}
const flush=()=>new Promise(r=>setTimeout(r,0));

test('sound stays locked until a tap; "Ton aktivieren" unlocks it with a confirmation chime',async()=>{
 const {S,contexts}=await setup();
 assert.equal(S.soundSupported(),true);assert.equal(S.soundReady(),false);
 assert.equal(S.playAlert(80),false,'no sound before a gesture');
 assert.equal(await S.unlockSound(80),true);
 assert.equal(S.soundReady(),true);assert.equal(contexts.length,1);assert.equal(contexts[0].oscillators,4,'confirmation chime');
 assert.equal(S.playAlert(80),true);assert.equal(contexts[0].oscillators,8);
});

test('unlocking asks for the "playback" audio session so iPad silent mode does not mute the alarm',async()=>{
 const {S,navigator}=await setup();
 await S.unlockSound(50);
 assert.equal(navigator.audioSession.type,'playback');
 const old=await setup({audioSession:false});
 assert.equal(await old.S.unlockSound(50),true,'browsers without navigator.audioSession still unlock');
});

test('a context that fails to resume is replaced by a fresh one on the next tap',async()=>{
 const {S,contexts}=await setup({resumeRejects:1});
 assert.equal(await S.unlockSound(50),false,'resume rejected: still locked');
 assert.equal(S.soundReady(),false);
 assert.equal(await S.unlockSound(50),true);
 assert.equal(contexts.length,2);assert.equal(contexts[0].closed,true,'the broken context is closed');
});

test('home-screen app: going to the background locks audio, shows the hint again, and any tap re-arms it without a chime',async()=>{
 const {S,contexts,hide,show,tap,document}=await setup({standalone:true});
 assert.equal(S.isStandaloneApp(),true);
 const stop=S.watchSoundLifecycle();let changes=0;const off=S.onSoundChange(()=>changes++);
 await S.unlockSound(50);assert.equal(S.soundReady(),true);
 hide();
 assert.equal(S.soundReady(),false,'context that may come back silent is dropped');assert.equal(contexts[0].closed,true);assert.ok(changes>0,'board is told to show the hint');
 show();assert.equal(S.soundReady(),false,'no audio without a new tap');
 assert.equal(S.playAlert(50),false);
 await tap();
 assert.equal(S.soundReady(),true);assert.equal(contexts.length,2);assert.equal(contexts[1].oscillators,0,'re-arming tap stays quiet');
 assert.equal(S.playAlert(50),true);assert.equal(contexts[1].oscillators,4);
 off();stop();assert.equal(document.count(),0,'cleanup removes every listener');
});

test('home-screen app: pagehide and a back/forward-cache restore also drop the context',async()=>{
 const {S,window}=await setup({standalone:true});S.watchSoundLifecycle();
 await S.unlockSound(50);window.dispatch('pagehide');assert.equal(S.soundReady(),false);
 await S.unlockSound(50);window.dispatch('pageshow',{persisted:false});assert.equal(S.soundReady(),true,'normal load keeps it');
 window.dispatch('pageshow',{persisted:true});assert.equal(S.soundReady(),false);
});

test('Safari tab and desktop: switching away keeps the unlocked context',async()=>{
 const {S,hide,show}=await setup({standalone:false});S.watchSoundLifecycle();
 assert.equal(S.isStandaloneApp(),false);
 await S.unlockSound(50);hide();show();
 assert.equal(S.soundReady(),true);assert.equal(S.playAlert(50),true);
});

test('desktop/Android installed app (display-mode standalone, no navigator.standalone): switching away keeps the context',async()=>{
 for(const displayMode of ['standalone','fullscreen']){
  const {S,window,hide,show}=await setup({displayMode});S.watchSoundLifecycle();
  assert.equal(S.isStandaloneApp(),false);
  await S.unlockSound(50);hide();show();window.dispatch('pagehide');window.dispatch('pageshow',{persisted:true});
  assert.equal(S.soundReady(),true);assert.equal(S.playAlert(50),true);
 }
});

test('WebKit interrupting the context locks audio; the tap that also hits "Ton aktivieren" unlocks once',async()=>{
 const {S,contexts,document}=await setup({standalone:true});S.watchSoundLifecycle();let changes=0;S.onSoundChange(()=>changes++);
 await S.unlockSound(50);changes=0;
 contexts[0].setState('interrupted');
 assert.equal(changes,1);assert.equal(S.soundReady(),false);assert.equal(S.playAlert(50),false);
 // The capture listener sees the button tap first; the button's unlock joins it instead of starting a second context.
 document.dispatch('click');const ok=await S.unlockSound(50);
 assert.equal(ok,true);assert.equal(contexts.length,2);assert.equal(contexts[1].oscillators,4,'one confirmation chime');
});

test('a resume() that stays pending (e.g. a scroll touchend) does not block the next tap or "Ton aktivieren"',async()=>{
 const {S,contexts,document}=await setup({standalone:true,resumeHangs:1});S.watchSoundLifecycle();
 document.dispatch('touchend');await flush();
 assert.equal(S.soundReady(),false);assert.equal(contexts.length,1);
 const ok=await S.unlockSound(50);
 assert.equal(ok,true);assert.equal(contexts.length,1,'same context');assert.equal(contexts[0].resumes,2,'resumed again in the new gesture');
 assert.equal(contexts[0].oscillators,4,'one confirmation chime');
});

test('without Web Audio the alarm reports no sound support and never throws',async()=>{
 const {S,tap}=await setup({hasAudio:false});S.watchSoundLifecycle();
 assert.equal(S.soundSupported(),false);assert.equal(await S.unlockSound(50),false);await tap();assert.equal(S.playAlert(50),false);
});
