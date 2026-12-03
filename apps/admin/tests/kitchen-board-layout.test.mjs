// Kitchen board on an iPad in portrait (820 px, operations.css): the three lanes share the width without a sideways scroll,
// long German product names break at syllables (hyphens with lang="de"), the preparation-time buttons are never cut off.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const css=readFileSync(new URL('../src/operations.css',import.meta.url),'utf8');
const sheet=new JSDOM(`<!doctype html><head><style>${css}</style></head>`).window.document.styleSheets[0];
const rules=[...sheet.cssRules];
const style=(selector,among=rules)=>among.find(r=>r.selectorText===selector)?.style;
// The value a selector's rules give a property (the last rule that sets it, as the cascade would).
const prop=(selector,name)=>rules.filter(r=>r.selectorText===selector).map(r=>r.style.getPropertyValue(name)).filter(Boolean).at(-1);
// The rules inside an @media or @container block with this condition.
const within=query=>rules.filter(r=>r.cssRules&&r.conditionText===query).flatMap(r=>[...r.cssRules]);

test('portrait 820 px: three kitchen lanes that shrink with the width, no fixed minimum and no sideways scroll',()=>{
 assert.equal(style('.board').getPropertyValue('grid-template-columns'),'repeat(3, minmax(0, 1fr))');
 const tablet=within('(max-width: 900px)');
 assert.ok(tablet.length,'a rule set for screens up to 900 px');
 for(const r of tablet){
  assert.doesNotMatch(r.style.getPropertyValue('grid-template-columns'),/\d+px/,`${r.selectorText} sets no fixed lane width`);
  assert.equal(r.style.getPropertyValue('overflow-x'),'',`${r.selectorText} does not scroll sideways`);
 }
 assert.ok(style('.kitchen-board .ticket',tablet),'the ticket gives up padding on a narrow lane');
 for(const html of ['../index.html','../kueche.html'])assert.equal(new JSDOM(readFileSync(new URL(html,import.meta.url),'utf8')).window.document.documentElement.lang,'de',`${html} is German, so hyphens:auto breaks at German syllables`);
});

test('ticket names break at syllables, only a word longer than the card anywhere',()=>{
 assert.equal(style('.ticket').getPropertyValue('hyphens'),'auto');
 for(const s of ['.ticket-items strong','.ticket-options > li','.ticket-removed','.ticket-summary','.ticket-meta'])assert.equal(prop(s,'overflow-wrap'),'break-word',s);
 for(const s of ['.ticket','.ticket-note'])assert.equal(prop(s,'grid-template-columns'),'minmax(0, 1fr)',`${s}: a long note or URL cannot widen the column past the card`);
 assert.match(prop('.ticket-meta > *','min-width'),/^0(px)?$/,'the time and customer name wrap inside the card');
});

test('preparation time: the confirm buttons wrap their label and stack in a narrow card instead of being cut off',()=>{
 assert.equal(style('.eta-chooser').getPropertyValue('container-type'),'inline-size');
 const btn=style('.eta-confirm .btn');
 assert.equal(btn.getPropertyValue('white-space'),'normal');
 assert.match(btn.getPropertyValue('min-width'),/^0(px)?$/);
 assert.equal(style('.eta-confirm',within('(max-width: 280px)'))?.getPropertyValue('grid-template-columns'),'minmax(0, 1fr)','one button per row in a card narrower than 280 px');
});

test('ticket ingredients are bullets: one disc per option, nested lists keep their own layout',()=>{
 assert.equal(prop('.ticket-options','list-style'),'disc');
 assert.notEqual(prop('.ticket-options','padding'),'0px','room for the bullet');
 // The item row's grid (quantity column) applies only to the item rows, never to an ingredient bullet.
 assert.ok(style('.ticket-items > li'),'item rows by direct child');
 assert.equal(style('.ticket-items li'),undefined,'no descendant rule that would turn a bullet into an item row');
 assert.equal(style('.ticket-components li'),undefined,'no descendant rule that would turn a bullet into a component row');
});
