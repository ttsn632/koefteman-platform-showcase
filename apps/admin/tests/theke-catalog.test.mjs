// The Theke's assortment loads once and is kept (thekeCatalog.ts, docs/THEKE.md "Sortiment laden"): shown at once on the
// next opening, refreshed in the background, option configs trusted only when read by the current opening, small
// picture variants from Storage's image transformation with the stored file as fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const C = await loadModule('../src/thekeCatalog.ts');

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
  };
}
const ROWS = {
  categories: [{ id: 'c1', name: 'Köfte', slug: 'koefte', sort_order: 1 }],
  products: [
    { id: 'p1', category_id: 'c1', name: 'Köfte im Brot', price_cents: 850, selling_price_gross_cents: 850, image_url: null, image_square_path: 't/a-square.webp', is_available: true, is_sold_out: false, sort_order: 1, tax_rate: 7 },
    { id: 'p2', category_id: 'c1', name: 'Ayran', price_cents: 250, selling_price_gross_cents: null, image_url: null, is_available: true, is_sold_out: false, sort_order: 2, tax_rate: 7 },
  ],
  menus: [{ productId: 'm1', config: { slots: {} }, banner: { card: 't/b-card.webp' } }],
};

test('a kept catalogue is read back from the browser (a new page load) and from memory', () => {
  C.clearThekeCatalogs();
  const storage = memoryStorage();
  C.writeThekeCatalog('t1', ROWS, 1000, storage);
  assert.ok(storage.getItem(C.catalogStorageKey('t1')));
  assert.deepEqual(C.readThekeCatalog('t1', 2000, storage)?.products.map(p => p.id), ['p1', 'p2']);
  C.clearThekeCatalogs(memoryStorage()); // memory gone (a reload), the browser copy stays
  const again = C.readThekeCatalog('t1', 2000, storage);
  assert.equal(again?.savedAt, 1000);
  assert.deepEqual(again?.menus, ROWS.menus);
});

test('another restaurant, a malformed or a too old copy is not shown', () => {
  C.clearThekeCatalogs();
  const storage = memoryStorage({ [C.catalogStorageKey('bad')]: '{"savedAt":1,"categories":[],"products":"x","menus":[]}', [C.catalogStorageKey('junk')]: 'not json' });
  C.writeThekeCatalog('t1', ROWS, 1000, storage);
  assert.equal(C.readThekeCatalog('t2', 2000, storage), null);
  assert.equal(C.readThekeCatalog('bad', 2000, storage), null);
  assert.equal(C.readThekeCatalog('junk', 2000, storage), null);
  assert.equal(C.readThekeCatalog('t1', 1000 + C.CATALOG_MAX_AGE_MS + 1, storage), null);
});

test('no or a blocked browser storage: the catalogue is kept in memory only, nothing throws', () => {
  C.clearThekeCatalogs();
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('quota'); }, removeItem() { throw new Error('blocked'); } };
  C.writeThekeCatalog('t1', ROWS, 1000, blocked);
  assert.equal(C.readThekeCatalog('t1', 2000, blocked)?.products.length, 2);
  C.clearThekeCatalogs(blocked);
  assert.equal(C.readThekeCatalog('t1', 2000, null), null);
});

test('option configs: kept per product, dropped with the product, fresh only when read by this opening', () => {
  C.clearThekeCatalogs();
  const storage = memoryStorage();
  C.writeThekeCatalog('t1', ROWS, 1000, storage);
  C.writeThekeOptions('t1', { p1: { groups: [1] }, p2: { groups: [] } }, 5000, storage);
  const kept = C.readThekeCatalog('t1', 5000, storage).options;
  assert.deepEqual(kept.p1, { config: { groups: [1] }, at: 5000 });
  assert.equal(C.optionIsFresh(kept.p1, 5000 + C.OPTION_FRESH_MS - 1), true);
  assert.equal(C.optionIsFresh(kept.p1, 5000 + C.OPTION_FRESH_MS), false);
  // Read before this opening of the Theke (since): shown as hint, read again before it opens a product.
  assert.equal(C.optionIsFresh(kept.p1, 6000, 5001), false);
  assert.equal(C.optionIsFresh(undefined, 6000), false);
  // A new catalogue keeps the configs of products still there.
  C.writeThekeCatalog('t1', { ...ROWS, products: ROWS.products.slice(0, 1) }, 7000, storage);
  assert.deepEqual(Object.keys(C.readThekeCatalog('t1', 7000, storage).options), ['p1']);
  // A refused order marks them old.
  C.expireThekeOptions('t1', 7000, storage);
  assert.equal(C.optionIsFresh(C.readThekeCatalog('t1', 7000, storage).options.p1, 7000), false);
});

test('sign-out clears every kept Theke catalogue and nothing else', () => {
  C.clearThekeCatalogs();
  const storage = memoryStorage({ 'koefteman-admin-view': 'theke' });
  C.writeThekeCatalog('t1', ROWS, 1000, storage);
  C.writeThekeCatalog('t2', ROWS, 1000, storage);
  C.clearThekeCatalogs(storage);
  assert.deepEqual([...storage.map.keys()], ['koefteman-admin-view']);
  assert.equal(C.readThekeCatalog('t1', 2000, storage), null);
});

function fakeDb(result = {}) {
  const calls = [];
  const query = table => {
    const q = { table, filters: [], select(cols) { q.cols = cols; return q; }, eq(k, v) { q.filters.push([k, v]); return q; }, order() { return q; },
      then(resolve, reject) { calls.push(['from', table, q.cols]); return Promise.resolve(result[table] ?? { data: [], error: null }).then(resolve, reject); } };
    return q;
  };
  return {
    calls,
    from: query,
    rpc(name, args) { calls.push(['rpc', name, args]); return Promise.resolve(result[name] ?? { data: [], error: null }); },
  };
}

test('fetch: one read for overlapping calls; archived products and rows without productId are left out', async () => {
  C.clearThekeCatalogs();
  const db = fakeDb({
    categories: { data: ROWS.categories, error: null },
    products: { data: [...ROWS.products, { id: 'old', name: 'Alt', archived_at: '2026-11-01' }], error: null },
    get_storefront_menus_v1: { data: [{ productId: 'm1', config: { a: 1 }, banner: null, offer: { priceCents: 1200, singleCents: 1400, savingsCents: 200 } }, { config: {} }, null], error: null },
  });
  const [a, b] = await Promise.all([C.fetchThekeCatalog(db, 't1'), C.fetchThekeCatalog(db, 't1')]);
  assert.equal(a, b);
  assert.equal(db.calls.length, 3);
  assert.deepEqual(a.products.map(p => p.id), ['p1', 'p2']);
  assert.deepEqual(a.menus, [{ productId: 'm1', config: { a: 1 }, banner: null, offer: { priceCents: 1200, singleCents: 1400, savingsCents: 200 } }], 'the offer kept for the kiosk\'s menu cards and dialog');
  assert.match(db.calls.find(c => c[1] === 'products')[2], /image_square_path/);
  await C.fetchThekeCatalog(db, 't1');
  assert.equal(db.calls.length, 6, 'a later call reads again');
});

test('fetch: an error rejects with its message (the Theke keeps what it shows)', async () => {
  C.clearThekeCatalogs();
  const db = fakeDb({ get_storefront_menus_v1: { data: null, error: { message: 'timeout' } } });
  await assert.rejects(C.fetchThekeCatalog(db, 't1'), /timeout/);
});

test('sign-out while a read runs: the finished read keeps nothing in memory or the browser', async () => {
  C.clearThekeCatalogs();
  const storage = memoryStorage();
  let release;
  const gate = new Promise(r => { release = r; });
  const base = fakeDb({ categories: { data: ROWS.categories, error: null }, products: { data: ROWS.products, error: null } });
  const db = { ...base, rpc: (name, args) => gate.then(() => base.rpc(name, args)) };
  const reading = C.fetchThekeCatalog(db, 't1');
  const optionsStarted = C.thekeGeneration();
  C.clearThekeCatalogs(storage);
  release();
  const rows = await reading;
  assert.equal(C.writeThekeCatalog('t1', rows, 1000, storage), null);
  assert.equal(C.readThekeCatalog('t1', 1000, storage), null);
  assert.equal(storage.map.size, 0);
  // A new read after the sign-out keeps its rows; option configs read before the sign-out do not reach them.
  const fresh = await C.fetchThekeCatalog(fakeDb({ products: { data: ROWS.products, error: null } }), 't1');
  assert.ok(C.writeThekeCatalog('t1', fresh, 2000, storage));
  C.writeThekeOptions('t1', { p1: { groups: [1] } }, 2000, storage, optionsStarted);
  assert.deepEqual(C.readThekeCatalog('t1', 2000, storage).options, {});
  assert.equal('generation' in JSON.parse(storage.getItem(C.catalogStorageKey('t1'))), false);
});

test('sameCatalogRows: an unchanged refresh does not re-render', () => {
  assert.equal(C.sameCatalogRows(null, ROWS), false);
  assert.equal(C.sameCatalogRows(structuredClone(ROWS), ROWS), true);
  assert.equal(C.sameCatalogRows({ ...ROWS, products: [{ ...ROWS.products[0], price_cents: 900 }, ROWS.products[1]] }, ROWS), false);
});

test('pictures: a small variant with both sides from the transformation, the stored file as fallback', () => {
  const asked = [];
  const db = { storage: { from: bucket => ({ getPublicUrl(path, options) {
    asked.push([bucket, path, options]);
    const t = options?.transform;
    return { data: { publicUrl: t ? `https://x/render/image/public/${bucket}/${path}?width=${t.width}&height=${t.height}&resize=${t.resize}&quality=${t.quality}` : `https://x/object/public/${bucket}/${path}` } };
  } }) } };
  assert.deepEqual(C.thekeImageSrc(db, { kind: 'photo', path: 't/a-square.webp' }, 'tile'), {
    src: 'https://x/render/image/public/product-images/t/a-square.webp?width=400&height=400&resize=cover&quality=75',
    fallback: 'https://x/object/public/product-images/t/a-square.webp',
  });
  assert.equal(C.thekeImageSrc(db, { kind: 'banner', path: 't/b-card.webp' }, 'tile').src,
    'https://x/render/image/public/menu-banners/t/b-card.webp?width=400&height=300&resize=cover&quality=75');
  assert.equal(C.thekeImageSrc(db, { kind: 'photo', path: 'p' }, 'thumb').src, 'https://x/render/image/public/product-images/p?width=120&height=120&resize=cover&quality=75');
  assert.equal(C.thekeImageSrc(db, { kind: 'banner', path: 'b' }, 'thumb').src, 'https://x/render/image/public/menu-banners/b?width=160&height=120&resize=cover&quality=75');
  for (const [, , options] of asked.filter(a => a[2])) assert.ok(options.transform.width && options.transform.height, 'width alone crops to the full height');
  assert.deepEqual(C.thekeImageSrc(db, { kind: 'url', url: 'https://cdn/x.jpg' }, 'tile'), { src: 'https://cdn/x.jpg', fallback: 'https://cdn/x.jpg' });
  assert.equal(C.thekeImageSrc(db, null, 'tile'), null);
});
