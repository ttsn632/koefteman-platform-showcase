// Usta's answer as it arrives (answerStream.ts): only whole lines or sentences go out, each after the session's check
// of everything so far, restored; a piece that fails the check stops the preview of the call; a new call withdraws it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {answerPreview}=await load('answerStream.ts');
const {createPseudonymSession}=await load('../../privacy/src/session.ts');

function run(pieces,{prepare}={}){
 const session=createPseudonymSession();
 const placeholders=prepare?prepare(session):{};
 const events=[];
 const preview=answerPreview(session,e=>events.push(e));
 for(const p of (typeof pieces==='function'?pieces(placeholders):pieces))p===null?preview.nextCall():preview.onText(p);
 return {events,preview};
}
const text=events=>events.filter(e=>e.type==='delta').map(e=>e.text).join('');

test('whole sentences and lines only; numbers, dates and abbreviations are never cut',()=>{
 const {events}=run(['Nr. 34','646 ist abge','holt. Am 02.','12. kam sie',' rein: 12,50 €. Danach','\nkam z. B. nichts',' mehr. Ende']);
 assert.deepEqual(events.filter(e=>e.type==='delta').map(e=>e.text),['Nr. 34646 ist abgeholt.',' Am 02.12. kam sie rein:',' 12,50 €. Danach\n','kam z. B. nichts mehr.']);
});

test('placeholders go out restored, and only whole',()=>{
 const {events}=run(p=>[`Der Kunde ${p.phone.slice(0,5)}`,`${p.phone.slice(5)} hat angerufen. Gut.`],
  {prepare:s=>({phone:/TELEFON_\d+/.exec(s.pseudonymize('Telefon +49 170 2223334'))[0]})});
 assert.equal(text(events),'Der Kunde +49 170 2223334 hat angerufen.');
});

test('a clear value or an unknown placeholder stops the preview of the call; the next call starts afresh',()=>{
 const {events}=run(['Erledigt. Ruf ihn an: 0170 2223334. Und dann',' noch mehr. Ende. ',null,'Neu. Gut. ']);
 assert.equal(events[0].text,'Erledigt.');
 assert.ok(!events.some(e=>e.type==='delta'&&/2223334/.test(e.text)));
 assert.deepEqual(events.slice(1),[{type:'reset'},{type:'delta',text:'Neu. Gut.'}]);
 const unknown=run(['Das war TELEFON_9 gestern. Mehr. ']);
 assert.deepEqual(unknown.events,[],'a placeholder the session never issued: nothing goes out');
});

test('nothing shown, nothing withdrawn: a call without text needs no reset',()=>{
 const {events}=run([null,'ohne Ende',null,'Fertig. ']);
 assert.deepEqual(events,[{type:'delta',text:'Fertig.'}]);
});
