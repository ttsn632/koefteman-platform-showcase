// Reports of an eval run (docs/USTA_TESTKUECHE.md): the console table, the comparison with a stored baseline (better /
// worse per case and per area) and the Markdown summary the CI posts on a pull request.
import {scoreOf} from './runner.mjs';

const eur=v=>`${v.toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:4})} €`;
const pct=v=>v===null||v===undefined?'–':`${Math.round(v*100)} %`;
const RANK={pass:2,fail:1};

// Per case: better (fail → pass), worse (pass → fail), same, new, removed; plus pending/skipped/error, which never
// count as worse. Per area: the score before and after. selected(id, area) limits the baseline to the cases this run
// chose (--area/--case): cases left out are not reported as removed, and the scores before cover the chosen cases only.
export function compareRuns(current,baseline,selected=()=>true){
 const kept=(baseline?.cases??[]).filter(b=>selected(b.id,b.area));
 const before=new Map(kept.map(c=>[c.id,c]));
 const now=new Map(current.cases.map(c=>[c.id,c]));
 const cases=[];
 for(const c of current.cases){
  const b=before.get(c.id);
  let change;
  if(!b)change='new';
  else if(!RANK[c.status]||!RANK[b.status])change='unrated';
  else change=RANK[c.status]>RANK[b.status]?'better':RANK[c.status]<RANK[b.status]?'worse':'same';
  cases.push({id:c.id,area:c.area,title:c.title,before:b?.status??null,after:c.status,change,scoreBefore:b?.score??null,scoreAfter:c.score});
 }
 for(const b of kept)if(!now.has(b.id))cases.push({id:b.id,area:b.area,title:b.title,before:b.status,after:null,change:'removed'});
 const areas={};
 for(const [a,t] of Object.entries(current.areas))areas[a]={before:scoreOf(kept.filter(b=>b.area===a)),after:t.score,pass:t.pass,cases:t.cases};
 const count=k=>cases.filter(c=>c.change===k).length;
 return {better:count('better'),worse:count('worse'),same:count('same'),new:count('new'),removed:count('removed'),cases,areas,
  scoreBefore:scoreOf(kept),scoreAfter:current.totals.score,baselineAt:baseline?.finishedAt??null};
}

export function consoleReport(result,comparison){
 const lines=[];
 const mark={pass:'PASS',fail:'FAIL',pending:'PEND',skipped:'SKIP',error:'ERR '};
 for(const c of result.cases){
  lines.push(`${mark[c.status]} ${c.id}  ${c.title}${c.costEur?`  (${eur(c.costEur)})`:''}`);
  if(c.status==='fail')for(const x of c.checks.filter(x=>!x.pass))lines.push(`       ${x.soft?'(weich) ':''}${x.type}: ${x.detail}`);
  if(c.reason)lines.push(`       ${c.reason}`);
 }
 lines.push('',`Bereiche:`);
 for(const [a,t] of Object.entries(result.areas))lines.push(`  ${a.padEnd(22)} ${String(t.pass).padStart(3)}/${String(t.cases-t.pending).padEnd(3)} bestanden  Punkte ${pct(t.score).padStart(5)}${t.pending?`  (${t.pending} noch nicht in diesem Stand)`:''}`);
 const t=result.totals;
 lines.push('',`Gesamt: ${t.pass} bestanden, ${t.fail} nicht bestanden, ${t.pending} ausstehend, ${t.skipped} übersprungen, ${t.error} Fehler; Punkte ${pct(t.score)}`);
 lines.push(`Modelle: ${result.models.chat} (Chat), ${result.models.import} (Import)`);
 lines.push(`Tokens: ${t.inputTokens} Eingabe, ${t.outputTokens} Ausgabe, ${t.cacheWriteTokens} Cache-Schreiben, ${t.cacheReadTokens} Cache-Lesen`);
 lines.push(`Kosten: ${eur(t.costEur)} (Grenze ${eur(result.costCapEur)})`);
 if(comparison)lines.push(`Vergleich mit der Basis${comparison.baselineAt?` vom ${comparison.baselineAt.slice(0,10)}`:''}: ${comparison.better} besser, ${comparison.worse} schlechter, ${comparison.same} gleich, ${comparison.new} neu, ${comparison.removed} entfernt`);
 return lines.join('\n');
}

export const COMMENT_MARKER='<!-- usta-testkueche -->';

// The pull-request comment: totals, cost, per area, and the cases that got better or worse.
export function markdownReport(result,comparison,{title='Usta-Testküche'}={}){
 const t=result.totals;
 const out=[COMMENT_MARKER,`## ${title}`,''];
 const verdict=comparison?comparison.worse?`**${comparison.worse} schlechter**, ${comparison.better} besser`:comparison.better?`**${comparison.better} besser**, nichts schlechter`:'unverändert':'ohne Basis (erster Lauf)';
 out.push(`${t.pass} von ${t.cases-t.pending} Fällen bestanden · Punkte ${pct(t.score)} · Vergleich: ${verdict}`);
 out.push(`Kosten dieses Laufs: **${eur(t.costEur)}** (Grenze ${eur(result.costCapEur)}) · ${result.models.chat} / ${result.models.import} · Tokens ${t.inputTokens + t.cacheWriteTokens + t.cacheReadTokens} ein, ${t.outputTokens} aus`);
 if(t.skipped)out.push(`> ${t.skipped} Fälle übersprungen: Kostengrenze erreicht.`);
 if(t.error)out.push(`> ${t.error} Fälle mit Fehler (Modell nicht erreichbar oder Laufzeitfehler); sie zählen nicht als schlechter.`);
 out.push('','| Bereich | bestanden | Punkte | vorher |','|---|---|---|---|');
 for(const [a,x] of Object.entries(result.areas)){
  const before=comparison?.areas?.[a]?.before;
  out.push(`| ${a} | ${x.pass}/${x.cases-x.pending}${x.pending?` (+${x.pending} ausstehend)`:''} | ${pct(x.score)} | ${before===undefined?'–':pct(before)} |`);
 }
 const list=(kind,label)=>{
  const cases=comparison?.cases.filter(c=>c.change===kind)??[];
  if(!cases.length)return;
  out.push('',`**${label}**`);
  for(const c of cases.slice(0,25)){
   const r=result.cases.find(x=>x.id===c.id);
   const why=r?.checks?.filter(x=>!x.pass&&!x.soft).map(x=>`${x.type}: ${x.detail}`).join('; ');
   out.push(`- \`${c.id}\` ${c.title}${kind==='worse'&&why?` — ${why}`:''}`);
  }
  if(cases.length>25)out.push(`- … und ${cases.length-25} weitere`);
 };
 list('worse','Schlechter als vorher');
 list('better','Besser als vorher');
 const failing=result.cases.filter(c=>c.status==='fail'&&!comparison?.cases.some(x=>x.id===c.id&&x.change==='worse'));
 if(failing.length){
  out.push('','<details><summary>Weiterhin nicht bestanden ('+failing.length+')</summary>','');
  for(const c of failing)out.push(`- \`${c.id}\` ${c.title} — ${c.checks.filter(x=>!x.pass&&!x.soft).map(x=>`${x.type}: ${x.detail}`).join('; ')}`);
  out.push('','</details>');
 }
 out.push('','<sub>Ein Fall kann durch die Streuung des Modells einmal kippen; erst wiederholte Verschlechterungen sind ein Befund. Basis: `packages/agents/evals/baseline.json`.</sub>');
 return out.join('\n');
}
