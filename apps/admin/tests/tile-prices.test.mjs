// Prices on one height (owner 30.11.2026, "die preise müssen bei den kacheln immer auf gleicher höhe sein"): in the
// Theke's product tiles and its option tiles the price sits at each tile's foot on one line,
// so the prices of a row stand on one height however many lines the name takes (counter.css).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const sheet=file=>{const css=readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8');return [...new JSDOM(`<!doctype html><head><style>${css}</style></head>`).window.document.styleSheets[0].cssRules]};
// The value the top-level rules naming exactly this selector give a property (the last one, as the cascade would).
const prop=(rules,selector,name)=>rules.filter(r=>r.selectorText?.split(/\s*,\s*/).includes(selector)).map(r=>r.style.getPropertyValue(name)).filter(Boolean).at(-1);

test('Theke product tiles: the foot at the bottom, the price on its last line and on one line',()=>{
 const rules=sheet('counter.css');
 assert.equal(prop(rules,'.theke-tile','display'),'flex');
 assert.equal(prop(rules,'.theke-tile','flex-direction'),'column');
 assert.equal(prop(rules,'.theke-tile-foot','margin-top'),'auto','the foot at the tile\'s bottom');
 assert.equal(prop(rules,'.theke-tile-foot','flex-wrap'),'wrap-reverse','a long hint wraps above the price, not below it');
 assert.equal(prop(rules,'.theke-tile-price','white-space'),'nowrap');
});

test('Theke option tiles: the price label at the foot, under − n +; a text tile centres its name above it',()=>{
 const rules=sheet('counter.css');
 assert.equal(prop(rules,'.theke-opt-price','margin-top'),'auto');
 assert.equal(prop(rules,'.theke-opt-price','white-space'),'nowrap');
 assert.equal(prop(rules,'.theke-opt.qty .theke-opt-price','order'),'1','the label under the stepper');
 assert.equal(prop(rules,'.theke-opt.qty .theke-opt-stepper','margin-top'),'auto');
 assert.equal(prop(rules,'.theke-opt:not(.with-img) .theke-opt-name','margin-block'),'auto');
 for(const sel of ['.theke-opt:not(.with-img) .theke-opt-price','.theke-opt:not(.with-img) .theke-opt-stepper'])assert.equal(prop(rules,sel,'margin-top'),'0');
});
