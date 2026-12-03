// The shop's dialog outside the shop (src/papier.css, docs/DESIGN_SYSTEM.md "Dialog-Bausteine"): its tokens are the
// shop's design "Papier" (apps/ordering/src/shop-v2.css :root), so the kiosk's dialog keeps the shop's colours, type and
// corners when the shop's change; and every piece the shop's dialog shows is scoped, so nothing leaks into the host page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const block = (css, selector) => {
  const at = css.split('}').find(rule => rule.split('{')[0].trim() === selector);
  assert.ok(at, `${selector} has a rule`);
  return Object.fromEntries(at.split('{')[1].split(';').map(d => d.trim()).filter(d => d.startsWith('--')).map(d => {
    const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()];
  }));
};

test('papier.css: the tokens are the shop\'s (shop-v2.css :root)', () => {
  const papier = block(read('../src/papier.css'), '.shop-ui');
  const shop = block(read('../../../apps/ordering/src/shop-v2.css'), ':root');
  assert.ok(Object.keys(papier).length >= 18);
  for (const [name, value] of Object.entries(papier)) assert.equal(value, shop[name], `${name} as in the shop`);
});

test('papier.css: every rule is scoped to the dialog (.shop-ui)', () => {
  const css = read('../src/papier.css');
  for (const rule of css.split('}')) {
    const prelude = rule.split('{')[0].trim();
    if (!prelude) continue;
    for (const selector of prelude.split(',')) assert.match(selector.trim(), /^(:where\()?\.shop-ui\b/, selector.trim());
  }
});
