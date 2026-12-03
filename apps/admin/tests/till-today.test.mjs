// "Kasse heute" (src/tillTodayModel.ts, src/TillToday.tsx, migration 202612022001_kitchen_till_today.sql): the kitchen's
// figures to count the till, today only. The model parses the RPC strictly. The RPC itself is checked against a real
// database in supabase/tests/kitchen_till_today (today only, aggregates only, the till roles, counted like HelloCash).
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const model=await loadModule('../src/tillTodayModel.ts');

test('model: only the kitchen role sees the card',()=>{
 assert.equal(model.seesTillToday('kitchen'),true);
 for(const role of ['owner','admin','staff','cashier','driver',null,undefined])assert.equal(model.seesTillToday(role),false,String(role));
});

test('model: the RPC answer is parsed strictly; anything malformed is null',()=>{
 const ok={day:'2026-12-02',since:'x',cashCents:12350,cardCents:4800,onlineCents:2700,totalCents:19850,orders:14,cancelled:1};
 assert.deepEqual(model.parseTillToday(ok),{day:'2026-12-02',cashCents:12350,cardCents:4800,onlineCents:2700,totalCents:19850,orders:14,cancelled:1});
 for(const bad of [null,undefined,'x',{},{...ok,day:'heute'},{...ok,cashCents:-1},{...ok,cardCents:1.5},{...ok,orders:'3'},{...ok,onlineCents:undefined}])
  assert.equal(model.parseTillToday(bad),null,JSON.stringify(bad));
 assert.equal(model.tillOrdersHint({orders:1,cancelled:0}),'bezahlt, keine Stornos');
 assert.equal(model.tillOrdersHint({orders:14,cancelled:2}),'bezahlt · 2 storniert (nicht mitgezählt)');
});
