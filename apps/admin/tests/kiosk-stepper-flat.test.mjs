// Kiosk cart stepper flat (owner 02.12.2026: "was ist mit dem schatten im warenkorb am kiosk bei + und - ist immernoch
// da"): the − and + of a cart line are buttons without a class, which base.css gives the primary shadow. The build ships
// base.css in a stylesheet loaded after kiosk.css (kiosk.html: kiosk-*.css, then counter-*.css), so kiosk.css must
// outrank base.css by specificity, not only come later in the source. jsdom's own cascade ignores specificity, so the
// winner is worked out here: every rule that matches, in that load order, sorted by specificity.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const css=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const {window}=new JSDOM(`<!doctype html><head><style>${css('../src/kiosk.css')}</style><style>${css('../src/ui/base.css')}</style></head>
<body><main class="ki ki-order"><ol class="ki-lines"><li class="ki-line"><span class="ki-qty">
<button type="button" aria-label="weniger">−</button><output>2</output><button type="button" aria-label="mehr">+</button>
<button type="button" class="ki-line-remove">Entfernen</button></span></li></ol></main></body>`);
const doc=window.document;

// Specificity [ids, classes/attributes/pseudo-classes, elements] of one selector: :where() counts nothing, :not() and
// :is() count their most specific argument.
function specificity(sel){
 let s=[0,0,0];const add=t=>{s=[s[0]+t[0],s[1]+t[1],s[2]+t[2]];};
 sel=sel.replace(/:where\((?:[^()]|\([^()]*\))*\)/g,'');
 sel=sel.replace(/:(?:not|is)\(((?:[^()]|\([^()]*\))*)\)/g,(_,args)=>{
  add(args.split(',').map(a=>specificity(a.trim())).reduce((a,b)=>(a[0]-b[0]||a[1]-b[1]||a[2]-b[2])>=0?a:b,[0,0,0]));return '';});
 s[0]+=(sel.match(/#[\w-]+/g)||[]).length;
 s[1]+=(sel.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g)||[]).length;
 s[2]+=(sel.replace(/\[[^\]]*\]/g,'').match(/(^|[\s>+~(])[a-z][\w-]*|::[\w-]+/gi)||[]).length;
 return s;
}
// The value of a property the cascade gives an element (top-level style rules, no !important in these sheets).
function cascaded(el,name){
 let best=null,order=0;
 for(const sheet of doc.styleSheets)for(const rule of sheet.cssRules){
  order++;const v=rule.style?.getPropertyValue(name);
  if(!v||!rule.selectorText)continue;
  for(const sel of rule.selectorText.split(/\s*,\s*(?![^()]*\))/)){
   if(sel.includes('::')||!el.matches(sel))continue;
   const sp=specificity(sel);
   if(!best||(sp[0]-best.sp[0]||sp[1]-best.sp[1]||sp[2]-best.sp[2]||order-best.order)>=0)best={sp,order,v,sel};
  }
 }
 return best;
}
const flat=w=>!w||w.v==='none';
const steppers=()=>[...doc.querySelectorAll('.ki-qty button:not(.ki-line-remove)')];

test('specificity helper: :not() counts its argument, a class outranks an element',()=>{
 assert.deepEqual(specificity('button:not([class]):not(:disabled)'),[0,2,1]);
 assert.deepEqual(specificity('.ki-qty button:not([class]):not(:disabled)'),[0,3,1]);
 assert.deepEqual(specificity(':where(.shop-ui) button'),[0,0,1]);
});

test('kiosk cart stepper: − and + are flat (no shadow, no native button look) with base.css loaded after kiosk.css',()=>{
 assert.equal(steppers().length,2);
 for(const b of steppers()){
  const w=cascaded(b,'box-shadow');
  assert.ok(flat(w),`${b.textContent}: box-shadow ${w?.v} from ${w?.sel}`);
  assert.equal(cascaded(b,'appearance')?.v,'none',`${b.textContent}: appearance`);
  assert.equal(cascaded(b,'border-width')?.v??cascaded(b,'border')?.v,'0',`${b.textContent}: border`);
 }
});

test('kiosk cart stepper: a focused − or + has no shadow either (base.css rings a bare button)',()=>{
 for(const b of steppers()){
  b.focus();
  const w=cascaded(b,'box-shadow');
  assert.ok(flat(w),`${b.textContent}: box-shadow ${w?.v} from ${w?.sel}`);
 }
});
