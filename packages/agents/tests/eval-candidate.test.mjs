// Usta-Testküche, learning from operation (src/evalCandidate.ts, docs/USTA_TESTKUECHE.md): which answers become a
// candidate, and that what is kept has no customer data left (pseudonymisation plus the second scrub), with codes and
// counts only besides. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const e=await load('evalCandidate.ts');
const GUEST=['Lena Fiktiv','0170 1234567','+49 30 0000 1101','lena.fiktiv@example.com','Probegasse 7','10117 Berlin','Mustermann-Test','Erika Beispiel',
 'DE89 3704 0044 0532 0130 00','4111 1111 1111 1111','Bitte ohne Zwiebeln'];

test('the scrub leaves no name, phone, e-mail, address, IBAN, card number or order note',()=>{
 const text=['Was ist mit der Bestellung von Frau Lena Fiktiv, Tel. 0170 1234567, lena.fiktiv@example.com?',
  'Lieferung an Probegasse 7, 10117 Berlin, klingeln bei Mustermann-Test. Notiz: Bitte ohne Zwiebeln',
  'Kunde: Erika Beispiel hat +49 30 0000 1101 angerufen, IBAN DE89 3704 0044 0532 0130 00, Karte 4111 1111 1111 1111, https://example.com/r/1'].join('\n');
 const out=e.scrubCandidateText(text);
 for(const g of GUEST)assert.ok(!out.includes(g),`left: ${g} in ${out}`);
 assert.match(out,/Notiz: \[entfernt\]/);
 assert.match(out,/Karte NUMMER, LINK/);
 assert.match(out,/Was ist mit der Bestellung von Frau/,'the question itself stays');
});

test('menu content, prices, order numbers, dates and times stay: they are what a test case needs',()=>{
 const text='Neue Karte:\nPasta\nSpaghetti Tomate 9,40 (EK 2,10)\nLasagne 11,50\nWas ist mit Bestellung 1006 von 12:30 am 03.11.2026? Kategorie | Produkt | KV';
 assert.equal(e.scrubCandidateText(text),text);
});

test('the history keeps the last four turns, scrubbed and cut',()=>{
 const history=[1,2,3,4,5].map(i=>({role:i%2?'user':'assistant',content:`Turn ${i}: Frau Lena Fiktiv ${'x'.repeat(700)}`}));
 const out=e.scrubHistory([...history,{role:'system',content:'nie'},'kaputt']);
 assert.equal(out.length,4);
 assert.deepEqual(out.map(t=>t.role),['assistant','user','assistant','user']);
 for(const t of out){assert.ok(t.content.length<=600);assert.ok(!t.content.includes('Lena Fiktiv'))}
});

test('which answers are candidates: errors, budget, left-out proposals, missing rows; never Art. 9, gates or outages',()=>{
 for(const code of ['model_refused','model_truncated','model_invalid_response','model_rejected','answer_check_failed','budget_exhausted','daily_budget_exhausted'])
  assert.equal(e.candidateOutcome({ok:false,code}),code);
 for(const code of ['special_category','invalid_question','agent_off','role_not_released','read_unavailable','model_rate_limited','model_unavailable','model_auth','budget_check_failed'])
  assert.equal(e.candidateOutcome({ok:false,code}),null,code);
 assert.equal(e.candidateOutcome({ok:true,proposals:[],dropped:[]}),null);
 assert.equal(e.candidateOutcome({ok:true,dropped:[{item:'Ayran',reason:'price_not_in_text'}]}),'dropped');
 assert.equal(e.candidateOutcome({ok:true,dropped:2}),'dropped','the kitchen counts dropped proposals');
 assert.equal(e.candidateOutcome({ok:true,dropped:[],coverage:{rows:37,taken:28,missing:[]}}),'rows_missing');
 assert.equal(e.candidateOutcome(null),null);
});

test('a candidate carries codes and counts only besides the scrubbed text; nothing for a good answer',()=>{
 const result={ok:true,answer:'Für Lena Fiktiv …',proposals:[{kind:'product.create',payload:{name:'Ayran'}},{kind:'product.create',payload:{name:'Cola'}}],
  dropped:[{item:'Lena Fiktiv',reason:'claim'},{item:'x',reason:'price_not_in_text'},{item:'y',reason:'price_not_in_text'}],open:[{name:'Tee'}],questions:['?'],
  coverage:{rows:37,taken:36,missing:[{name:'Pommes'}]}};
 const c=e.evalCandidateOf({area:'sortiment',result,question:'Leg Ayran für 2,50 an, sagt Frau Lena Fiktiv',history:[{role:'user',content:'Hallo von lena.fiktiv@example.com'}],
  calls:[{model:'anthropic:claude-haiku-5-5',inputTokens:100,outputTokens:20,cacheWriteTokens:5,cacheReadTokens:7},{model:'anthropic:claude-haiku-5-5',inputTokens:10,outputTokens:2,cacheWriteTokens:0,cacheReadTokens:70}]});
 assert.equal(c.outcome,'rows_missing');
 assert.deepEqual([c.model,c.inputTokens,c.outputTokens,c.cacheWriteTokens,c.cacheReadTokens],['anthropic:claude-haiku-5-5',110,22,5,77]);
 assert.deepEqual(c.detail,{dropped:{claim:1,price_not_in_text:2},proposals:{'product.create':2},openPrices:1,questions:1,coverage:{rows:37,taken:36}});
 const all=JSON.stringify(c);
 assert.ok(!all.includes('Lena Fiktiv')&&!all.includes('example.com')&&!all.includes('Pommes')&&!all.includes('Ayran"'),all);
 assert.match(c.requestText,/^Leg Ayran für 2,50 an/);
 assert.equal(e.evalCandidateOf({area:'sortiment',result:{ok:true,dropped:[]},question:'ok',calls:[]}),null);
 assert.equal(e.evalCandidateOf({area:'import',result:{ok:false,code:'model_refused'},question:'',calls:[],file:'pdf',pages:3}).requestText,'[PDF ohne Nachricht]');
 assert.equal(e.evalCandidateOf({area:'sortiment',result:{ok:true,proposals:[{kind:'product.update'}],dropped:[]},question:'Karte',calls:[]}),null,'a good answer with proposals is no candidate');
});
