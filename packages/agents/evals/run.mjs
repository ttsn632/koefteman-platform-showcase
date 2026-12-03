#!/usr/bin/env node
// Usta-Testküche: runs the eval catalogue against Usta's agent code with the real model (docs/USTA_TESTKUECHE.md).
//   pnpm --filter @koefteman/agents eval                       every case, real model (ANTHROPIC_API_KEY from the env)
//   pnpm --filter @koefteman/agents eval -- --area orders      one area (comma-separated for several)
//   … --case sortiment.vat                                     cases whose id starts so
//   … --list | --validate                                      show or check the catalogue, no model call
//   … --provider fake                                          plumbing only: a fake model, 0 €
//   … --max-eur 0.50 --concurrency 3 --repeat 1                cost cap of the run, parallel cases, runs per case
//   … --out file.json --compare baseline.json --summary-md comment.md --write-baseline --fail-on-worse
// The key is read from the environment only and never written anywhere; results hold the synthetic Testküche only.
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {anthropicProvider,fakeProvider,loadCatalogue,runCatalogue,validateCatalogue} from './lib/runner.mjs';
import {CHECK_TYPES} from './lib/checks.mjs';
import {compareRuns,consoleReport,markdownReport} from './lib/report.mjs';

const HERE=dirname(fileURLToPath(import.meta.url));
const BASELINE=`${HERE}/baseline.json`;
const args=process.argv.slice(2).filter(a=>a!=='--');
const flag=name=>args.includes(`--${name}`);
const value=(name,fallback)=>{const i=args.indexOf(`--${name}`);return i>=0&&args[i+1]&&!args[i+1].startsWith('--')?args[i+1]:fallback};
const write=(file,content)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,content)};

const areas=loadCatalogue();
const problems=validateCatalogue(areas,CHECK_TYPES);
if(problems.length){console.error(`Katalog fehlerhaft:\n${problems.map(p=>`  ${p}`).join('\n')}`);process.exit(2)}
const wantAreas=value('area')?.split(',');
const wantCase=value('case');
const selected=(id,area)=>(!wantAreas||wantAreas.includes(area))&&(!wantCase||id.startsWith(wantCase));
const cases=areas.flatMap(a=>a.cases).filter(c=>selected(c.id,c.area));
if(flag('validate')){console.log(`Katalog in Ordnung: ${areas.length} Bereiche, ${areas.reduce((n,a)=>n+a.cases.length,0)} Fälle.`);process.exit(0)}
if(flag('list')){for(const a of areas.filter(a=>!wantAreas||wantAreas.includes(a.name))){console.log(`${a.name} (${a.title}, ${a.agent}):`);for(const c of a.cases.filter(c=>!wantCase||c.id.startsWith(wantCase)))console.log(`  ${c.id}  ${c.title}`)}process.exit(0)}
if(!cases.length){console.error('Keine Fälle ausgewählt.');process.exit(2)}

let provider;
try{provider=value('provider','anthropic')==='fake'?fakeProvider():await anthropicProvider(process.env)}
catch(error){console.error(`Kein Modell: ${error.message}. ANTHROPIC_API_KEY setzen (nie in eine Datei) oder --provider fake.`);process.exit(2)}
const maxEur=Number(value('max-eur',process.env.USTA_EVAL_MAX_EUR??'0.50'));
if(!(maxEur>0)){console.error('--max-eur muss größer als 0 sein.');process.exit(2)}
let git=null;
try{git=execFileSync('git',['-C',HERE,'rev-parse','--short','HEAD'],{encoding:'utf8'}).trim()}catch{git=null}

console.log(`Usta-Testküche: ${cases.length} Fälle, Modell ${provider.models.chat} / ${provider.models.import}, Kostengrenze ${maxEur.toFixed(2)} €`);
const result=await runCatalogue(cases,{provider,maxEur,git,concurrency:Number(value('concurrency','3')),repeat:Number(value('repeat','1')),
 onCase:(c,i,n)=>process.stderr.write(`[${i+1}/${n}] ${c.status.padEnd(7)} ${c.id}\n`)});

const comparePath=value('compare',existsSync(BASELINE)?BASELINE:null);
const baseline=comparePath&&existsSync(comparePath)?JSON.parse(readFileSync(comparePath,'utf8')):null;
const comparison=baseline?compareRuns(result,baseline,selected):null;
console.log(`\n${consoleReport(result,comparison)}`);
const out=value('out',`${HERE}/results/latest.json`);
write(out,JSON.stringify({...result,...(comparison?{comparison}:{})},null,1)+'\n');
console.log(`Ergebnis: ${out}`);
if(value('summary-md'))write(value('summary-md'),markdownReport(result,comparison)+'\n');
if(flag('write-baseline')){
 if(provider.name!=='anthropic'){console.error('Eine Basis entsteht nur mit dem echten Modell.');process.exit(2)}
 write(BASELINE,JSON.stringify(result,null,1)+'\n');
 console.log(`Basis geschrieben: ${BASELINE} (prüfen und committen)`);
}
process.exit(flag('fail-on-worse')&&comparison?.worse?1:0);
