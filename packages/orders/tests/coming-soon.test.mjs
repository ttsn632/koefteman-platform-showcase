// "Bald verfügbar" (src/coming-soon.ts, migration 202611032001): the same rule as public.product_is_coming_soon. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const c=await load('coming-soon.ts');

test('today in the restaurant time zone, not the device clock: 23:30 UTC on 30.11. is already 01.12. in Berlin',()=>{
 assert.equal(c.localToday(new Date('2026-11-30T23:30:00Z')),'2026-12-01');
 assert.equal(c.localToday(new Date('2026-11-30T22:59:00Z')),'2026-11-30');
 assert.equal(c.localToday(new Date('2026-11-30T23:30:00Z'),'UTC'),'2026-11-30');
 assert.equal(c.localToday(new Date('2026-11-30T23:30:00Z'),'Not/AZone'),'2026-12-01','an unknown zone falls back to Berlin');
});

test('coming soon: switched on and without a day or before it; on and after the day orderable without a switch',()=>{
 const today='2026-11-04';
 assert.equal(c.isComingSoon({coming_soon:false,available_from:null},today),false);
 assert.equal(c.isComingSoon({},today),false);
 assert.equal(c.isComingSoon({coming_soon:true,available_from:null},today),true);
 assert.equal(c.isComingSoon({coming_soon:true,available_from:'2026-12-01'},today),true);
 assert.equal(c.isComingSoon({coming_soon:true,available_from:'2026-12-01'},'2026-11-30'),true);
 assert.equal(c.isComingSoon({coming_soon:true,available_from:'2026-12-01'},'2026-12-01'),false);
 assert.equal(c.isComingSoon({coming_soon:true,available_from:'2026-12-01'},'2026-12-02'),false);
});

test('the note on the greyed-out card: "Ab 01.12." with a day, else "Bald verfügbar"; none when orderable',()=>{
 assert.equal(c.comingSoonLabel({coming_soon:true,available_from:'2026-12-01'},'2026-11-04'),'Ab 01.12.');
 assert.equal(c.comingSoonLabel({coming_soon:true,available_from:null},'2026-11-04'),'Bald verfügbar');
 assert.equal(c.comingSoonLabel({coming_soon:true,available_from:'2026-12-01'},'2026-12-01'),null);
 assert.equal(c.comingSoonLabel({coming_soon:false,available_from:null},'2026-11-04'),null);
 assert.equal(c.longDate('2026-12-01'),'01.12.2026');
 assert.equal(c.shortDate('2026-12-01'),'01.12.');
});
