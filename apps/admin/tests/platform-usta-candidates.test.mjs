// Usta-Testküche in the platform console (src/PlatformConsole.tsx "Usta-Testküche", src/platformModel.ts, migration
// 202611031701, docs/USTA_TESTKUECHE.md): candidates from operation listed by status, exported as the draft of an eval
// case the catalogue refuses until its expectation is written, reviewed (promoted / discarded) on the audited RPCs,
// and the collection switched per business; a 42501 locks the console. jsdom, fake database; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';
import {loadCatalogue,validateCatalogue} from '../../../packages/agents/evals/lib/runner.mjs';
import {CHECK_TYPES} from '../../../packages/agents/evals/lib/checks.mjs';

const m=await loadModule('../src/platformModel.ts');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
const ACTIVE={listed:true,aal:'aal2',active:true};
const CANDIDATE={id:'0c0ffee0-0000-4000-8000-000000000001',createdAt:'2026-11-03T11:00:00Z',expiresAt:'2026-12-03T11:00:00Z',area:'sortiment',outcome:'rows_missing',
 status:'new',model:'anthropic:claude-haiku-5-5',inputTokens:900,outputTokens:300,cacheWriteTokens:100,cacheReadTokens:50,
 requestText:'Hier ist die Karte als Tabelle, KV = Netto-EK …',history:[{role:'user',content:'Hallo, hier NAME'}],detail:{coverage:{rows:37,taken:28}}};
const DATA={candidates:[CANDIDATE],counts:{new:1,promoted:4,discarded:2},tenants:[{id:'t1',name:'Testküche',usta:true,collecting:true},{id:'t2',name:'Ohne Usta',usta:false,collecting:false}]};
const fakeDb=(answers={})=>{const calls=[];return {calls,rpc(name,args){calls.push([name,args]);const a=answers[name]??{data:null,error:{code:'42501'}};
 return Promise.resolve(typeof a==='function'?a(args):a)}}};

test('a candidate becomes the draft of an eval case: scrubbed text, the outcome as a note, an expectation still to write',()=>{
 const draft=m.candidateCaseDraft(CANDIDATE);
 assert.equal(draft.id,'sortiment-proposals.candidate-0c0ffee0');
 assert.equal(draft.question,CANDIDATE.requestText);
 assert.deepEqual(draft.history,CANDIDATE.history);
 assert.equal(draft._candidate.outcome,'rows_missing');
 assert.equal(m.candidateFileName(CANDIDATE),'sortiment-proposals-candidate-0c0ffee0.json');
 // The catalogue refuses the draft until the reviewer writes the expectation.
 const area={...loadCatalogue().find(a=>a.name==='sortiment-proposals')};
 const problems=validateCatalogue([{...area,cases:[{...draft,area:'sortiment-proposals',agent:'sortiment',file:'x.json'}]}],CHECK_TYPES);
 assert.deepEqual(problems,['x.json sortiment-proposals.candidate-0c0ffee0: unknown check TODO_ERWARTUNG_FESTLEGEN']);
 const imported=m.candidateCaseDraft({...CANDIDATE,area:'import',requestText:'[PDF ohne Nachricht]'});
 assert.equal(imported.id.split('.')[0],'menu-photo-pdf');
 assert.ok(imported.attachments&&!imported.question,'an import needs an invented fixture; the file was never kept');
 assert.equal(JSON.parse(m.candidatesExport([CANDIDATE,CANDIDATE])).length,2);
 assert.equal(m.candidateOutcomeLabel('rows_missing'),'Zeilen fehlen');
 assert.equal(m.platformViewOf('/plattform/usta-testkueche'),'platformUsta');
});

test('the page lists candidates by status, reviews and switches per business on the audited RPCs; 42501 locks',async()=>{
 const db=fakeDb({platform_usta_eval_candidates_v1:{data:DATA,error:null},platform_review_usta_eval_candidate_v1:{data:{id:CANDIDATE.id,status:'discarded'},error:null},
  platform_set_usta_eval_candidates_v1:{data:{tenantId:'t1',enabled:false,deleted:3},error:null}});
 const page=await mountComponent('PlatformConsole.tsx',{view:'platformUsta',db,mfa:{},status:ACTIVE,onStatus(){}});
 try{
  assert.equal(text(page.$('h1')),'Usta-Testküche');
  assert.deepEqual(db.calls[0],['platform_usta_eval_candidates_v1',{p_status:'new',p_limit:100}]);
  assert.match(text(page.$('.usta-candidate')),/Zeilen fehlen · Sortiment.*anthropic:claude-haiku-5-5 · 1050 Tokens ein, 300 aus.*Person: Hallo, hier NAME.*KV = Netto-EK.*"rows":37,"taken":28/);
  assert.match(text(page.$('.platform-page')),/Neu \(1\).*Übernommen \(4\).*Verworfen \(2\)/);
  await page.click(page.$$('.usta-candidate button').find(b=>text(b)==='Verwerfen'));
  assert.deepEqual(db.calls.find(c=>c[0]==='platform_review_usta_eval_candidate_v1'),['platform_review_usta_eval_candidate_v1',{p_id:CANDIDATE.id,p_status:'discarded'}]);
  const rows=page.$$('.list-row');
  assert.deepEqual(rows.map(r=>text(r.querySelector('.list-row-title'))),['Testküche'],'only businesses with Usta');
  await page.click(rows[0].querySelector('button'));
  assert.deepEqual(db.calls.find(c=>c[0]==='platform_set_usta_eval_candidates_v1'),['platform_set_usta_eval_candidates_v1',{p_tenant_id:'t1',p_enabled:false}]);
  assert.match(text(page.$('.platform-page')),/Sammeln ausgeschaltet, 3 Kandidaten gelöscht/);
 }finally{await page.done()}
 const statuses=[];
 const locked=await mountComponent('PlatformConsole.tsx',{view:'platformUsta',db:fakeDb(),mfa:{},status:ACTIVE,onStatus:s=>statuses.push(s)});
 try{assert.deepEqual(statuses,[{...ACTIVE,active:false}])}finally{await locked.done()}
});
