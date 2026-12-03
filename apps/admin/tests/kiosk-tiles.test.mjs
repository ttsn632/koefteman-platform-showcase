// Kiosk product tiles show their picture and name (iPad, 01.12.2026: "am ipad zeigt er auch keine produkte an"): a tile
// is a <button> laid out as a flex column, and the browsers' own button style aligns flex items to the start. The
// picture holds only absolutely placed children and the text block is an inline-size container, so both shrank to no
// width and only the price showed. The tile stretches its items across its width (kiosk.css).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const rules=[...new JSDOM(`<!doctype html><head><style>${readFileSync(new URL('../src/kiosk.css',import.meta.url),'utf8')}</style></head>`).window.document.styleSheets[0].cssRules];
// The value the top-level rules naming exactly this selector give a property (the last one, as the cascade would).
const prop=(selector,name)=>rules.filter(r=>r.selectorText?.split(/\s*,\s*/).includes(selector)).map(r=>r.style.getPropertyValue(name)).filter(Boolean).at(-1);

test('kiosk product tile: a flex column button that stretches its picture and name across its width',()=>{
 assert.equal(prop('.ki-tile','display'),'flex');
 assert.equal(prop('.ki-tile','flex-direction'),'column');
 assert.equal(prop('.ki-tile','align-items'),'stretch','a button aligns its flex items to the start by default: picture and name would have no width');
});
