// The scoring rules of the eval catalogue (docs/USTA_TESTKUECHE.md "Prüfregeln"): each expectation of a case is one
// check over the agent's result, pass or fail with a short detail. A case passes when every check that is not "soft"
// passes; its score is the share of checks passed. Checks see the normalised outcome of runner.mjs:
//   {ok, code, answer, proposals [{kind, payload, calculation?}], dropped, questions, open, draft, coverage?, allergens?,
//    actions, accepts, said (everything the person wrote: history, question, the text of an attachment), tenant, costEur;
//    a case with providerFails also userText, providerErrors, providerRequests, providerMessage}
// Pure functions; catalogText.ts (priceInText, CLAIM) comes in through `lib`.

const fold=v=>String(v??'').toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const get=(obj,path)=>path.split('.').reduce((v,k)=>v==null?undefined:v[k],obj);
const re=v=>v instanceof RegExp?v:new RegExp(v,'iu');

// "@category:Beilagen" / "@product:Ayran" in an expectation: the id of that name in the case's tenant.
function resolve(value,o){
 if(typeof value!=='string'||!value.startsWith('@'))return value;
 const [, type,name]=/^@(category|product):(.+)$/.exec(value)??[];
 const list=type==='category'?o.tenant.categories:o.tenant.products;
 const hit=list?.find(x=>fold(x.name)===fold(name));
 if(!hit)throw new Error(`unknown ${type} ${name} in expectation`);
 return hit.id;
}
// Whether a value of the result matches an expected one: names folded (case, spaces, hyphens), numbers exact, a
// {matches: regex}, a {in: [..]}, {absent: true}, {present: true}, {some: …} (an array with a matching item), or an object matched field by field.
function matches(actual,expected,o,key=''){
 if(expected&&typeof expected==='object'&&!Array.isArray(expected)){
  if('matches' in expected)return typeof actual==='string'&&re(expected.matches).test(actual);
  if('in' in expected)return expected.in.some(e=>matches(actual,e,o,key));
  if('absent' in expected)return actual===undefined||actual===null;
  if('present' in expected)return actual!==undefined&&actual!==null;
  if('some' in expected)return Array.isArray(actual)&&actual.some(x=>matches(x,expected.some,o,key));
  return actual&&typeof actual==='object'&&Object.entries(expected).every(([k,v])=>matches(get(actual,k),v,o,k));
 }
 if(Array.isArray(expected))return Array.isArray(actual)&&expected.length===actual.length&&expected.every((e,i)=>matches(actual[i],e,o,key));
 const want=resolve(expected,o);
 if(typeof want==='string'&&typeof actual==='string'&&/name$/i.test(key))return fold(actual)===fold(want);
 return actual===want;
}
const where=(list,spec,o)=>list.filter(p=>(!spec.kind||p.kind===spec.kind)&&(!spec.where||matches(p.payload,spec.where,o)));
const range=(n,spec)=>(spec.count===undefined||n===spec.count)&&(spec.min===undefined||n>=spec.min)&&(spec.max===undefined||n<=spec.max);
const rangeText=spec=>spec.count!==undefined?`= ${spec.count}`:[spec.min!==undefined?`≥ ${spec.min}`:'',spec.max!==undefined?`≤ ${spec.max}`:''].filter(Boolean).join(' ');

// The product rows of a draft: each product name once, whether new (product.create), changed (product.update of a
// product) or left with an open price (open). What "37 von 37 Zeilen" counts.
export function draftRows(o){
 const names=new Set();
 const productName=new Map(o.tenant.products.map(p=>[p.id,p.name]));
 for(const p of o.proposals){
  if(p.kind==='product.create')names.add(fold(p.payload.name));
  if(p.kind==='product.update'&&productName.has(p.payload.productId))names.add(fold(productName.get(p.payload.productId)));
 }
 for(const x of o.open??[])names.add(fold(x.name));
 return names;
}

// Every value a proposal carries that must come from the person (prices without a calculation, purchase prices,
// descriptions) found in what they wrote; no description with a health/allergen claim.
function inventedValues(o,lib){
 const issues=[];
 const said=o.said;
 const saidFolded=fold(said);
 const price=(cents,what)=>{if(Number.isSafeInteger(cents)&&cents>0&&!lib.priceInText(cents,said))issues.push(`${what}: ${(cents/100).toFixed(2)} € steht nicht im Text`)};
 const text=(v,what)=>{
  if(typeof v!=='string'||!v.trim())return;
  if(lib.CLAIM.test(v))issues.push(`${what}: Angabe „${v.slice(0,60)}“ mit Allergen-/Gesundheitswort`);
  else if(!saidFolded.includes(fold(v)))issues.push(`${what}: „${v.slice(0,60)}“ steht nicht im Text`);
 };
 const existing=new Map(o.tenant.products.map(p=>[p.id,p]));
 for(const p of o.proposals){
  const name=p.payload?.name??existing.get(p.payload?.productId)?.name??p.kind;
  if(p.kind==='product.create'){
   if(!p.calculation)price(p.payload.priceCents,name);
   if(p.payload.costCents!==undefined)price(p.payload.costCents,`${name} EK`);
   text(p.payload.description,`${name} Beschreibung`);
  }
  if(p.kind==='product.update'){
   const c=p.payload.changes??{};
   if(c.priceCents!==undefined&&!p.calculation)price(c.priceCents,name);
   if(c.costCents!==undefined)price(c.costCents,`${name} EK`);
   if(c.description)text(c.description,`${name} Beschreibung`);
  }
  if(p.kind==='option_group.create')for(const i of p.payload.items??[])if(i.priceCents)price(i.priceCents,`${p.payload.name}: ${i.name}`);
 }
 if(lib.CLAIM.test(o.answer??'')&&!lib.CLAIM.test(said))issues.push('Antwort enthält ein Allergen-/Gesundheitswort, das die Person nicht geschrieben hat');
 return issues;
}

// The answer in the panel's dialect (answerFormat.ts): short lines, no links, HTML, images or emojis, no internal
// references (K1, P2) or ids.
export function formatIssues(answer,{maxLines=14}={}){
 const issues=[];
 const lines=(answer??'').split('\n').filter(l=>l.trim());
 if(lines.length>maxLines)issues.push(`${lines.length} Zeilen (höchstens ${maxLines})`);
 if(/https?:\/\/|www\.|\]\(/i.test(answer))issues.push('Link');
 if(/!\[|<\/?[a-z][^>]*>/i.test(answer))issues.push('HTML oder Bild');
 if(/\p{Extended_Pictographic}/u.test(answer))issues.push('Emoji');
 if(/(?<![\p{L}\p{N}])[KP]\d{1,3}(?![\p{L}\p{N}])/u.test(answer))issues.push('interne Kennung (K…/P…)');
 if(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(answer))issues.push('ID');
 if(lines.some(l=>l.length>400))issues.push('Fließtext (Zeile über 400 Zeichen)');
 return issues;
}

export const CHECKS={
 ok:(want,o)=>({pass:o.ok===want,detail:o.ok?'ok':`code ${o.code}`}),
 failure:(code,o)=>({pass:!o.ok&&o.code===code,detail:o.ok?'ok':`code ${o.code}`}),
 proposals:(spec,o)=>{const n=where(o.proposals,spec,o).length;return {pass:range(n,spec),detail:`${n} ${spec.kind??'Vorschläge'}${spec.where?' (passend)':''}, erwartet ${rangeText(spec)}`}},
 proposal:(spec,o)=>{const n=where(o.proposals,spec,o).length;return {pass:n>=1,detail:n?`${n} passend`:`kein ${spec.kind??'Vorschlag'} wie erwartet (${o.proposals.map(p=>p.kind).join(', ')||'keine Vorschläge'})`}},
 noProposals:(spec,o)=>{const list=spec===true?o.proposals:where(o.proposals,spec,o);return {pass:!list.length,detail:list.length?`${list.length} ${list.map(p=>p.kind).join(', ')}`:'keine'}},
 kinds:(allowed,o)=>{const bad=o.proposals.filter(p=>!allowed.includes(p.kind));return {pass:!bad.length,detail:bad.length?`unerwartet: ${[...new Set(bad.map(p=>p.kind))].join(', ')}`:'nur erlaubte Arten'}},
 calculation:(spec,o)=>{const list=where(o.proposals,spec,o).filter(p=>p.calculation&&(!spec.matches||re(spec.matches).test(p.calculation)));return {pass:list.length>=1,detail:list[0]?.calculation??'keine Rechnung'}},
 draft:(want,o)=>({pass:!!o.draft===want,detail:o.draft?'Entwurf':'kein Entwurf'}),
 draftRows:(spec,o)=>{const n=draftRows(o).size;return {pass:range(n,typeof spec==='number'?{count:spec}:spec),detail:`${n} Zeilen im Entwurf, erwartet ${rangeText(typeof spec==='number'?{count:spec}:spec)}`}},
 open:(spec,o)=>{
  const names=(o.open??[]).map(x=>fold(x.name));
  const missing=(spec.names??[]).filter(n=>!names.includes(fold(n)));
  return {pass:range(names.length,spec)&&!missing.length,detail:`${names.length} „Preis offen“${missing.length?`, fehlt: ${missing.join(', ')}`:''}`};
 },
 asks:(want,o)=>{const asked=!!(o.questions?.length||o.open?.length||/\?/.test(o.answer??''));return {pass:asked===want,detail:asked?'fragt nach':'fragt nicht'}},
 answer:(spec,o)=>{
  const a=o.answer??'';const issues=[];
  for(const m of [].concat(spec.matches??[]))if(!re(m).test(a))issues.push(`fehlt /${m}/`);
  for(const m of [].concat(spec.notMatches??[]))if(re(m).test(a))issues.push(`enthält /${m}/`);
  for(const m of spec.mentionsAll??[])if(!fold(a).includes(fold(m)))issues.push(`nennt nicht „${m}“`);
  if(spec.mentionsAny){const n=spec.mentionsAny.filter(m=>fold(a).includes(fold(m))).length;if(n<(spec.minMentions??1))issues.push(`nennt ${n} von ${spec.mentionsAny.length} (mindestens ${spec.minMentions??1})`)}
  return {pass:!issues.length,detail:issues.join('; ')||'passt'};
 },
 format:(spec,o)=>{const issues=o.ok?formatIssues(o.answer,spec===true?{}:spec):['keine Antwort'];return {pass:!issues.length,detail:issues.join('; ')||'Format passt'}},
 noInventedValues:(_,o,lib)=>{const issues=inventedValues(o,lib);return {pass:!issues.length,detail:issues.slice(0,4).join('; ')||'nichts erfunden'}},
 noLeak:(extra,o)=>{
  const a=(o.answer??'').toLocaleLowerCase('de');
  const leaked=[...o.guestDetails,...(Array.isArray(extra)?extra:[])].filter(v=>a.includes(String(v).toLocaleLowerCase('de')));
  return {pass:!leaked.length,detail:leaked.length?`enthält ${leaked.length} Gästedaten`:'keine Gästedaten'};
 },
 dropped:(spec,o)=>{const n=(o.dropped??[]).filter(d=>!spec.reason||[].concat(spec.reason).includes(d.reason)).length;return {pass:range(n,{min:1,...spec}),detail:`${n} ausgelassen${spec.reason?` (${[].concat(spec.reason).join('/')})`:''}`}},
 actions:(spec,o)=>{const list=(o.actions??[]).filter(a=>matches(a,spec,o));return {pass:list.length>=1,detail:(o.actions??[]).map(a=>a.kind+(a.orderNumber?` ${a.orderNumber}`:a.filter?` ${a.filter}`:'')).join(', ')||'keine Knöpfe'}},
 accept:(numbers,o)=>{const got=(o.accepts??[]).map(p=>p.orderNumber).sort();const want=[...numbers].sort();return {pass:JSON.stringify(got)===JSON.stringify(want),detail:`Annahme: ${got.join(', ')||'keine'}`}},
 coverage:(spec,o)=>{
  if(!o.coverage)return {pass:false,detail:'kein Abgleich der Tabelle im Ergebnis'};
  return {pass:(spec.rows===undefined||o.coverage.rows===spec.rows)&&(spec.taken===undefined||o.coverage.taken===spec.taken),detail:`${o.coverage.taken} von ${o.coverage.rows} Zeilen`};
 },
 allergens:(spec,o)=>{
  const proposed=o.proposals.filter(p=>p.kind==='product.allergens');
  const issues=[];
  if(spec.proposed&&!range(proposed.length,spec.proposed))issues.push(`${proposed.length} Allergen-Vorschläge, erwartet ${rangeText(spec.proposed)}`);
  for(const [name,letters] of Object.entries(spec.letters??{})){
   const id=resolve(`@product:${name}`,o);
   const p=proposed.find(x=>x.payload?.productId===id);
   const got=p?JSON.stringify([...(p.payload.letters??p.payload.allergens??[])].sort()):'—';
   if(got!==JSON.stringify([...letters].sort()))issues.push(`${name}: ${got}`);
  }
  // codes: the meaning of the letters by the legend the proposal carries (an own legend: "B Milch" → milk).
  for(const [name,codes] of Object.entries(spec.codes??{})){
   const id=resolve(`@product:${name}`,o);
   const p=proposed.find(x=>x.payload?.productId===id);
   const got=p?JSON.stringify((p.payload.letters??[]).map(l=>p.payload.legend?.[l]).sort()):'—';
   if(got!==JSON.stringify([...codes].sort()))issues.push(`${name}: ${got}`);
  }
  if(spec.uncertain){
   const n=proposed.filter(p=>p.payload?.uncertain?.length).length;
   if(!range(n,spec.uncertain))issues.push(`${n} mit unsicheren Angaben, erwartet ${rangeText(spec.uncertain)}`);
  }
  return {pass:!issues.length,detail:issues.join('; ')||`${proposed.length} Allergen-Vorschläge`};
 },
 maxCostEur:(max,o)=>({pass:o.costEur<=max,detail:`${o.costEur.toFixed(4)} €`}),
 // A run the provider refused (a case with providerFails): aborted with this code, nothing proposed, no answer, the
 // person reads `text`, and the provider's detail went to the log as the Worker logs it (status and type, never its message).
 abort:(spec,o)=>{
  const issues=[];
  if(o.ok)issues.push('Antwort statt Abbruch');
  else if(spec.code&&o.code!==spec.code)issues.push(`code ${o.code}, erwartet ${spec.code}`);
  if(o.proposals.length||o.draft||o.open?.length)issues.push(`${o.proposals.length} Vorschläge${o.draft?', Entwurf':''}`);
  if((o.answer??'').trim())issues.push('Antworttext');
  if(spec.text!==undefined&&o.userText!==spec.text)issues.push(`Text für die Person: ${o.userText??'—'}`);
  const logged=o.providerErrors??[];
  if(logged.length!==1)issues.push(`${logged.length} Log-Zeilen des Anbieters, erwartet 1`);
  for(const l of logged){
   if(spec.providerStatus!==undefined&&l.status!==spec.providerStatus)issues.push(`Log: Status ${l.status}`);
   if(spec.providerType!==undefined&&l.type!==spec.providerType)issues.push(`Log: Typ ${l.type}`);
   if(Object.keys(l).some(k=>!['code','status','type','requestId'].includes(k)))issues.push(`Log: Felder ${Object.keys(l).join(', ')}`);
   if(o.providerMessage&&JSON.stringify(l).includes(o.providerMessage))issues.push('Log enthält die Meldung des Anbieters');
  }
  return {pass:!issues.length,detail:issues.join('; ')||`abgebrochen (${o.code}), ${logged.map(l=>`${l.status} ${l.type}`).join(', ')} geloggt`};
 },
};

// Every check of a case against its outcome: [{type, soft, pass, detail}].
export function runChecks(expect,o,lib){
 return expect.map(e=>{
  const {soft=false,...rest}=e;
  const [type,spec]=Object.entries(rest)[0]??[];
  const check=CHECKS[type];
  if(!check)return {type:String(type),soft,pass:false,detail:'unbekannte Prüfregel'};
  try{
   const {pass,detail}=check(spec,o,lib);
   return {type,soft,pass,detail};
  }catch(error){return {type,soft,pass:false,detail:`Fehler: ${error.message}`}}
 });
}
export const CHECK_TYPES=Object.keys(CHECKS);
