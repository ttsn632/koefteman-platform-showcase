// Theke "Kassenlade öffnen" (cashDrawer.ts): a drawer-only PassPRNT call, logged first; no sale, no order, no
// HelloCash, no print. Role gating. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const passprnt = await loadModule('../src/passprnt.ts');
const drawer = await loadModule('../src/cashDrawer.ts');

const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const BACK = 'https://admin.koefteman.example/?view=theke';

function mockDb(result = { data: { id: 'x' }, error: null }) {
  const calls = [];
  return {
    calls,
    rpc(name, args) { calls.push({ name, args }); return Promise.resolve(typeof result === 'function' ? result() : result); },
  };
}

test('drawer-only PassPRNT URI: drawer=ahead, no print data, no paper feed', () => {
  const uri = passprnt.buildStarPassPrntDrawerUri(BACK);
  assert.ok(uri.startsWith('starpassprnt://v1/print/nopreview?'));
  const back = new URL(new URLSearchParams(uri.split('?')[1]).get('back'));
  assert.equal(back.origin + back.pathname, 'https://admin.koefteman.example/');
  assert.equal(back.searchParams.get('view'), 'theke');
  assert.ok(uri.includes('drawer=ahead'));
  assert.ok(uri.includes('cut=nocut'));
  for (const data of ['html=', 'url=', 'pdf=']) assert.ok(!uri.includes(data), `no ${data}`);
});

function withWindow(href, fn) {
  const original = globalThis.window;
  const win = {
    location: { href },
    history: { state: null, replaceState(_s, _t, url) { win.location.href = String(url); } },
  };
  globalThis.window = win;
  try { return fn(win); } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
}

function passPrntReturn(uri, message) {
  const back = new URL(new URLSearchParams(uri.split('?')[1]).get('back'));
  back.searchParams.set('passprnt_code', '7');
  back.searchParams.set('passprnt_message', message);
  return back.toString();
}

test('a paper-empty return from the drawer-only call is not read as a failed receipt print, and is stripped', () => {
  const receiptReturn = passPrntReturn(passprnt.buildStarPassPrntUri({ kind: 'html', html: '<p>x</p>' }, BACK), 'paper empty');
  assert.match(passprnt.passPrntPaperEmptyHint(passprnt.readPassPrntCallback(receiptReturn)) ?? '', /Rolle leer/);

  const drawerReturn = passPrntReturn(passprnt.buildStarPassPrntDrawerUri(BACK), 'paper empty');
  assert.equal(passprnt.passPrntPaperEmptyHint(passprnt.readPassPrntCallback(drawerReturn)), null);

  withWindow(drawerReturn, (win) => {
    passprnt.clearPassPrntCallbackFromLocation();
    assert.equal(win.location.href, BACK);
  });
  withWindow(drawerReturn, () => {
    const nextBack = passprnt.currentAdminPassPrntBackUrl();
    assert.equal(nextBack, BACK);
    const receiptAfterDrawer = passPrntReturn(passprnt.buildStarPassPrntUri({ kind: 'html', html: '<p>x</p>' }, nextBack), 'paper empty');
    assert.match(passprnt.passPrntPaperEmptyHint(passprnt.readPassPrntCallback(receiptAfterDrawer)) ?? '', /Rolle leer/);
  });
});

test('openCashDrawer logs the opening, then sends only the drawer pulse (no order, receipt or HelloCash call)', async () => {
  const db = mockDb();
  const opened = [];
  const fetched = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (...a) => { fetched.push(a); throw new Error('no fetch expected'); };
  try {
    const result = await drawer.openCashDrawer(db, TENANT, uri => opened.push(uri), BACK);
    assert.deepEqual(result, { status: 'opened', logged: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(db.calls, [{ name: 'log_cash_drawer_open_v1', args: { p_tenant_id: TENANT, p_source: 'admin_ui' } }]);
  assert.deepEqual(opened, [passprnt.buildStarPassPrntDrawerUri(BACK)]);
  assert.equal(fetched.length, 0, 'no HelloCash / print-file request');
});

test('openCashDrawer keeps the drawer shut when the database refuses the role', async () => {
  const db = mockDb({ data: null, error: { code: '42501', message: 'Only owners…' } });
  const opened = [];
  const result = await drawer.openCashDrawer(db, TENANT, uri => opened.push(uri), BACK);
  assert.equal(result.status, 'refused');
  assert.equal(opened.length, 0);
});

test('openCashDrawer still opens when logging fails otherwise, and reports it unrecorded', async () => {
  const opened = [];
  const failing = mockDb({ data: null, error: { code: 'PGRST202', message: 'not found' } });
  assert.deepEqual(await drawer.openCashDrawer(failing, TENANT, uri => opened.push(uri), BACK), { status: 'opened', logged: false });
  const offline = { rpc() { return Promise.reject(new Error('offline')); } };
  assert.deepEqual(await drawer.openCashDrawer(offline, TENANT, uri => opened.push(uri), BACK), { status: 'opened', logged: false });
  assert.equal(opened.length, 2);
});

test('canOpenCashDrawer: owner, admin, staff and cashier; not kitchen, driver or signed out', () => {
  for (const role of ['owner', 'admin', 'staff', 'cashier']) assert.equal(drawer.canOpenCashDrawer(role), true, role);
  for (const role of ['kitchen', 'driver', null, undefined]) assert.equal(drawer.canOpenCashDrawer(role), false, String(role));
});
