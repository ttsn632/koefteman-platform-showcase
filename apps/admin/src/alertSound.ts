// WebAudio chime for new orders. Browsers block audio until a user gesture, so the board calls unlockSound() from the
// "Ton aktivieren" button and watchSoundLifecycle() re-arms it on any later tap; playAlert() stays silent until then.
// iPadOS/iOS home-screen web apps (standalone) need two extras (docs/KITCHEN_DELIVERY_UX.md, "Küchen-iPad"):
// - Web Audio defaults to the "ambient" audio session, which silent mode mutes; navigator.audioSession.type='playback'
//   (Safari 16.4+) lets the alarm play like media.
// - after the app was in the background WebKit can keep a context that reports "running" but stays silent, or one
//   that no longer resumes. So a standalone app drops its context when hidden (the board then asks for a tap again),
//   and every unlock inside a gesture resumes the current context again while an earlier resume() is still pending,
//   otherwise starts a fresh one.
type Ctx=AudioContext;
let ctx:Ctx|null=null;let arming:Promise<boolean>|null=null;
const listeners=new Set<()=>void>();
const notify=()=>listeners.forEach(l=>l());

function contextClass():typeof AudioContext|null{
 if(typeof window==='undefined')return null;
 return window.AudioContext??(window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext??null;
}

export function soundSupported(){return !!contextClass()}

export function soundReady(){return ctx?.state==='running'}

// Called with the new readiness whenever audio gets unlocked or locked again (e.g. the app went to the background).
export function onSoundChange(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener)}}

// Only iOS/iPadOS home-screen apps set navigator.standalone; desktop/Android installed apps keep the tab behavior.
export function isStandaloneApp(){
 return typeof navigator!=='undefined'&&(navigator as Navigator&{standalone?:boolean}).standalone===true;
}

function preferPlayback(){
 try{const s=(navigator as Navigator&{audioSession?:{type:string}}).audioSession;if(s&&s.type!=='playback')s.type='playback'}catch{}
}

function discard(){
 const c=ctx;if(!c)return;ctx=null;arming=null;c.onstatechange=null;
 try{void Promise.resolve(c.close()).catch(()=>{})}catch{}
 notify();
}

// The synchronous part (audio session, new context, resume()) must run inside the gesture; only the result is awaited.
function arm():Promise<boolean>{
 preferPlayback();
 if(ctx?.state==='running')return Promise.resolve(true);
 if(!arming||!ctx){
  discard();
  const C=contextClass();if(!C)return Promise.resolve(false);
  let n:Ctx;try{n=new C()}catch{return Promise.resolve(false)}
  ctx=n;n.onstatechange=()=>{if(ctx===n)notify()};
 }
 const c=ctx;
 const p=(async()=>{try{await c.resume()}catch{}return ctx===c&&c.state==='running'})();
 arming=p;void p.then(()=>{if(arming===p)arming=null;if(ctx===c)notify()});
 return p;
}

function chime(c:Ctx,volumePercent:number){
 const peak=Math.min(1,Math.max(0.1,volumePercent/100))*0.6;const start=c.currentTime+0.02;
 [[880,0],[1175,0.22],[880,0.6],[1175,0.82]].forEach(([freq,offset])=>{
  const osc=c.createOscillator(),gain=c.createGain();osc.type='sine';osc.frequency.value=freq;
  const t=start+offset;gain.gain.setValueAtTime(0.0001,t);gain.gain.exponentialRampToValueAtTime(peak,t+0.02);gain.gain.exponentialRampToValueAtTime(0.0001,t+0.2);
  osc.connect(gain).connect(c.destination);osc.start(t);osc.stop(t+0.22);
 });
}

// Must run inside a click/touch handler. Plays a short confirmation chime when it succeeds.
export async function unlockSound(volumePercent:number){
 if(!await arm()||!ctx)return false;
 chime(ctx,volumePercent);return true;
}

// Returns false when the browser has suspended audio again (e.g. iOS after locking); the board then asks for a tap.
export function playAlert(volumePercent:number){
 if(!ctx||ctx.state!=='running')return false;
 chime(ctx,volumePercent);
 try{navigator.vibrate?.([200,100,200])}catch{}
 return true;
}

// While the alarm is on: any tap re-arms locked audio (no chime), and a home-screen app drops its context when it goes
// to the background or comes back from the back/forward cache. Returns the cleanup.
export function watchSoundLifecycle(){
 if(typeof document==='undefined')return()=>{};
 const gesture=()=>{if(!soundReady())void arm()};
 const visibility=()=>{if(document.visibilityState==='hidden'&&isStandaloneApp())discard()};
 const pagehide=()=>{if(isStandaloneApp())discard()};
 const pageshow=(e:PageTransitionEvent)=>{if(e.persisted&&isStandaloneApp())discard()};
 const gestures=['click','touchend','keydown'] as const;
 gestures.forEach(t=>document.addEventListener(t,gesture,true));
 document.addEventListener('visibilitychange',visibility);window.addEventListener('pagehide',pagehide);window.addEventListener('pageshow',pageshow);
 return()=>{gestures.forEach(t=>document.removeEventListener(t,gesture,true));document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pagehide',pagehide);window.removeEventListener('pageshow',pageshow)};
}
