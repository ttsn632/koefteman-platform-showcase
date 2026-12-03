// Nothing is preselected at the Theke (captain 28.11.2026, "es ist nie nirgendswo was vorausgewählt ab jetzt", and
// "in der theke ist immer samurai angewählt"): the Theke (src/Counter.tsx, admin and kitchen app alike) mounted in jsdom
// against a mocked Supabase. Every product and every menu opens with no option chosen, whatever defaultSelected says,
// and a second line or a second order starts empty again after Samurai was chosen for the first. Synthetic data, no
// network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const require = createRequire(new URL('../package.json', import.meta.url));
const srcRoot = new URL('../src/', import.meta.url);
const pkgRoot = new URL('../../../packages/', import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'theke-no-preselect-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const written = new Set();
const outPath = (file) => {
  const rel = relative(fileURLToPath(srcRoot), fileURLToPath(file));
  return join(dir, rel.startsWith('..') ? join('_packages', relative(fileURLToPath(pkgRoot), fileURLToPath(file))) : rel).replace(/\.tsx?$/, '.mjs');
};
function emit(file) {
  if (written.has(String(file))) return;
  written.add(String(file));
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
    .replace(/^import ["'][^"']+\.css["'];?$/gm, '')
    .replace(/from ["']([^"']+)["']/g, (match, specifier) => {
      if (specifier === './main') return `from '${pathToFileURL(join(dir, 'testMain.mjs')).href}'`;
      if (['react', 'react/jsx-runtime', 'react-dom', 'lucide-react'].includes(specifier)) return `from '${pathToFileURL(require.resolve(specifier)).href}'`;
      if (specifier.startsWith('@koefteman/')) {
        const [, pkg, ...module] = specifier.split('/');
        const target = new URL(`${pkg}/src/${module.join('/')}.ts`, pkgRoot);
        emit(target);
        return `from '${pathToFileURL(outPath(target)).href}'`;
      }
      if (!specifier.startsWith('.')) throw new Error(`unexpected import ${specifier} in ${file}`);
      const target = ['.ts', '.tsx'].map((ext) => new URL(specifier + ext, file)).find((url) => existsSync(url));
      emit(target);
      return `from '${pathToFileURL(outPath(target)).href}'`;
    });
  mkdirSync(dirname(outPath(file)), { recursive: true });
  writeFileSync(outPath(file), js);
}
writeFileSync(join(dir, 'testMain.mjs'), 'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__thekeSupabase[key]});\n');
emit(new URL('Counter.tsx', srcRoot));
const { default: Counter } = await import(pathToFileURL(outPath(new URL('Counter.tsx', srcRoot))).href);
const { createElement: h } = await import('react');

const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const product = (id, name, cents, category_id) => ({
  id, category_id, name, description: null, price_cents: cents, selling_price_gross_cents: cents, image_url: null, image_square_path: null,
  is_available: true, is_sold_out: false, coming_soon: false, available_from: null, archived_at: null, sort_order: 0, tax_rate: 7, deposit_cents: 0,
});
// The Soßen group of the Köfte im Brot: 1 inklusive, Samurai first and still flagged as preselected (an old flag the
// Theke must ignore), Chili-Öl free.
const SAUCES = {
  groups: [{ id: 'sauce', name: 'Soße', description: null, minSelections: 1, maxSelections: 2, isRequired: true, freeSelectionCount: 1, showImages: false, showDescriptions: false }],
  items: [
    { id: 'samurai', groupId: 'sauce', name: 'Samurai', description: null, imageUrl: null, linkedProductId: null, chargeCents: 30, taxRate: 7, maxQuantity: 1, defaultSelected: true },
    { id: 'knoblauch', groupId: 'sauce', name: 'Knoblauch', description: null, imageUrl: null, linkedProductId: null, chargeCents: 30, taxRate: 7, maxQuantity: 1, defaultSelected: false },
    { id: 'chili', groupId: 'sauce', name: 'Chili-Öl', description: null, imageUrl: null, linkedProductId: null, chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: false },
  ],
};
// A menu whose main dish is the Köfte im Brot (the only product of its required slot, so it is set already) and whose
// drink slot flags Ayran as preselected.
const MENU = {
  pricingMode: 'fixed_plus_surcharges', priceCents: 1190, taxRate: 7,
  slots: {
    groups: [
      { id: 'main', name: 'Hauptgericht', description: null, minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0, showImages: false, showDescriptions: false },
      { id: 'drink', name: 'Getränk', description: null, minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0, showImages: false, showDescriptions: false },
    ],
    items: [
      { id: 's-brot', groupId: 'main', name: 'Köfte im Brot', description: null, imageUrl: null, linkedProductId: 'brot', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: true },
      { id: 's-ayran', groupId: 'drink', name: 'Ayran', description: null, imageUrl: null, linkedProductId: 'ayran', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: true },
      { id: 's-cola', groupId: 'drink', name: 'Cola', description: null, imageUrl: null, linkedProductId: 'cola', chargeCents: 50, taxRate: 19, maxQuantity: 1, defaultSelected: false },
    ],
  },
  products: {
    brot: { priceCents: 890, taxRate: 7, options: SAUCES },
    ayran: { priceCents: 250, taxRate: 7, options: { groups: [], items: [] } },
    cola: { priceCents: 290, taxRate: 19, options: { groups: [], items: [] } },
  },
};

function thekeSupabase() {
  const rows = {
    categories: [{ id: 'cat', name: 'Köfte', slug: 'koefte', sort_order: 0 }],
    products: [product('brot', 'Köfte im Brot', 890, 'cat'), product('menu', 'Köfte Menü', 1190, 'cat'),
      product('ayran', 'Ayran', 250, null), { ...product('cola', 'Cola', 290, null), image_url: 'https://img.test/cola.png' }],
  };
  const query = (data) => {
    const q = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q, maybeSingle: () => Promise.resolve({ data: data[0] ?? null, error: null }),
      then: (resolve, reject) => Promise.resolve({ data, error: null }).then(resolve, reject) };
    return q;
  };
  return {
    from: (table) => query(rows[table] ?? []),
    async rpc(name, args = {}) {
      if (name === 'get_product_options_v1') return { data: args.p_product_id === 'brot' ? SAUCES : { groups: [], items: [] }, error: null };
      if (name === 'get_storefront_menus_v1') return { data: [{ productId: 'menu', config: MENU, banner: null }], error: null };
      return { data: null, error: null };
    },
    auth: { getSession: async () => ({ data: { session: { access_token: 'jwt' } } }) },
    channel() { const c = { on: () => c, subscribe: () => c }; return c; },
    removeChannel() {},
  };
}

async function mountTheke(role) {
  const { JSDOM } = require('jsdom');
  const win = new JSDOM('<!doctype html><body></body>', { url: 'https://admin.koefteman.example/theke', pretendToBeVisual: true }).window;
  win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const keys = ['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT', '__thekeSupabase'];
  const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const db = thekeSupabase();
  for (const key of keys) {
    const value = key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === '__thekeSupabase' ? db : win[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const { act } = require('react');
  const { createRoot } = require('react-dom/client');
  const container = win.document.createElement('div');
  win.document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async (ms = 20) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
  await act(async () => { root.render(h(Counter, { tenantId: TENANT, role })); });
  await settle();
  const doc = win.document;
  const click = async (el) => { assert.ok(el, 'element to click'); await act(async () => { el.click(); }); await settle(); };
  // The tile of a product, on its tab (the menus come first).
  const tile = async (name) => {
    for (const tab of doc.querySelectorAll('.theke-cat')) {
      const hit = [...doc.querySelectorAll('.theke-tile')].find((b) => b.querySelector('.theke-tile-name')?.textContent === name);
      if (hit) return hit;
      await click(tab);
    }
    return [...doc.querySelectorAll('.theke-tile')].find((b) => b.querySelector('.theke-tile-name')?.textContent === name);
  };
  // An option tile of the step shown (src/ThekeConfigurator.tsx), by its name.
  const chip = (name) => [...doc.querySelectorAll('.theke-opt')].find((b) => b.querySelector('.theke-opt-name')?.textContent?.startsWith(name));
  // The chosen tiles of the step shown, by name (without the price label).
  const chosen = () => [...doc.querySelectorAll('.theke-opt.on')].map((b) => b.querySelector('.theke-opt-name')?.textContent);
  // A menu's parts on top: what each shows as chosen (the slot name with "wählen" while nothing is).
  const parts = () => [...doc.querySelectorAll('.theke-part')].map((b) => [b.querySelector('strong')?.textContent, b.querySelector('.theke-part-text span')?.textContent]);
  const button = (re) => [...doc.querySelectorAll('button')].find((b) => re.test(b.textContent ?? ''));
  return {
    tile, chip, chosen, parts, button, click, settle, doc,
    async close() {
      await act(async () => root.unmount());
      for (const [key, desc] of Object.entries(saved)) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
    },
  };
}

for (const role of ['owner', 'kitchen']) {
  test(`Theke (${role}): a product opens with no sauce chosen, also after Samurai was chosen for the line before`, async () => {
    const t = await mountTheke(role);
    try {
      await t.click(await t.tile('Köfte im Brot'));
      assert.deepEqual(t.chosen(), [], 'Samurai flagged as preselected is not chosen');
      assert.equal(t.button(/^Soße wählen$/)?.disabled, true, 'the required sauce is asked for');
      await t.click(t.chip('Samurai'));
      assert.ok(t.button(/^Hinzufügen/), 'the add button once the sauce is chosen');
      assert.deepEqual(t.chosen(), ['Samurai']);
      await t.click(t.button(/^Hinzufügen/));
      assert.match(t.doc.querySelector('.theke-line-detail')?.textContent ?? '', /Samurai/, 'the first line has Samurai');
      await t.click(await t.tile('Köfte im Brot'));
      assert.deepEqual(t.chosen(), [], 'the second line starts empty');
      await t.click(t.button(/^Abbrechen$/));
      await t.click(await t.tile('Köfte im Brot'));
      assert.deepEqual(t.chosen(), [], 'and so does the dialog after Abbrechen');
    } finally {
      await t.close();
    }
  });

  test(`Theke (${role}): a menu opens with its sauce and its drink unchosen, whatever the slots flag`, async () => {
    const t = await mountTheke(role);
    try {
      await t.click(await t.tile('Köfte Menü'));
      assert.deepEqual(t.parts(), [['Köfte im Brot', 'Hauptgericht'], ['Getränk', 'Getränk wählen']],
        'only the slot that offers one product is set; Ayran flagged as preselected is not chosen');
      assert.deepEqual(t.chosen(), [], 'the dialog opens on the Köfte\'s sauce, none chosen');
      await t.click(t.chip('Samurai'));
      assert.deepEqual(t.chosen(), ['Samurai']);
      assert.deepEqual(t.parts()[0], ['Köfte im Brot', 'Samurai']);
      await t.click(t.button(/^Abbrechen$/));
      await t.click(await t.tile('Köfte Menü'));
      assert.deepEqual(t.chosen(), [], 'a new menu starts without the sauce chosen before');
      assert.deepEqual(t.parts(), [['Köfte im Brot', 'Hauptgericht'], ['Getränk', 'Getränk wählen']]);
    } finally {
      await t.close();
    }
  });
}

// The price labels at the Theke count live like the shop's (captain 29.11.2026: "nimmt zwei und es steht immernoch
// gratis bei den anderen"): once the free sauce is chosen every other sauce says "+0,30 €", Chili-Öl stays gratis and
// keeps the free sauce; the rule says so in the shop's words; the drink part shows the drinks' photos.
test('Theke: price labels switch live after the free sauce, Chili-Öl stays gratis, the price rule and the drink photos', async () => {
  const t = await mountTheke('owner');
  const labels = () => [...t.doc.querySelectorAll('.theke-opt')].map((b) => `${b.querySelector('.theke-opt-name')?.textContent} ${b.querySelector('.theke-opt-price')?.textContent.replace(/\s/g, ' ')}`);
  try {
    await t.click(await t.tile('Köfte Menü'));
    assert.match(t.doc.querySelector('.theke-cfg-rule')?.textContent.replace(/\s/g, ' ') ?? '', /1 Soße gratis · Chili-Öl immer gratis · jede weitere Soße \+0,30 €/);
    assert.deepEqual(labels(), ['Samurai gratis', 'Knoblauch gratis', 'Chili-Öl gratis']);
    await t.click(t.chip('Chili-Öl'));
    assert.deepEqual(labels(), ['Samurai gratis', 'Knoblauch gratis', 'Chili-Öl gratis'], 'Chili-Öl uses no free sauce');
    await t.click(t.chip('Samurai'));
    assert.deepEqual(labels(), ['Samurai gratis', 'Knoblauch +0,30 €', 'Chili-Öl gratis'], 'the free sauce is used: the others at once +0,30 €');
    const drink = [...t.doc.querySelectorAll('.theke-part')][1];
    assert.ok(drink.querySelector('.theke-part-media.is-drinks.is-1'), 'a drink with a photo: its picture, no placeholder');
    assert.equal(drink.querySelectorAll('.theke-part-media img').length, 1, 'Ayran has no photo');
  } finally {
    await t.close();
  }
});
