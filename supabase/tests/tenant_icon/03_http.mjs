// Tenant icon checks over HTTP, the way the admin UI (supabase-js), API/AI clients and the Workers reach them: the real
// Storage API for the files and PostgREST for the RPCs, with a member's JWT, and the service role the Workers read with.
// Runs inside the Storage API container (Node, no internet). Phase "active" runs first; run.sh then suspends the
// restaurant and runs "suspended".
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const STORAGE = 'http://localhost:5000';
const REST = process.env.ICON_TEST_REST_URL;
const SECRET = process.env.AUTH_JWT_SECRET;
const BUCKET = 'tenant-icons';
const SIZES = [32, 180, 192, 512];
const A = '7e200000-0000-4000-8000-000000000001', B = '7e200000-0000-4000-8000-000000000002';
const users = {
  owner: '7e200000-0000-4000-8000-0000000000a1', admin: '7e200000-0000-4000-8000-0000000000a2', staff: '7e200000-0000-4000-8000-0000000000a3',
  kitchen: '7e200000-0000-4000-8000-0000000000a4', driver: '7e200000-0000-4000-8000-0000000000a5', otherAdmin: '7e200000-0000-4000-8000-0000000000b1',
};

const b64url = value => Buffer.from(value).toString('base64url');
function jwt(payload) {
  const body = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 600 }))}`;
  return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
}
const token = who => jwt(who === 'service' ? { role: 'service_role' } : who ? { sub: users[who], role: 'authenticated', aud: 'authenticated' } : { role: 'anon' });
const auth = who => ({ authorization: `Bearer ${token(who)}`, apikey: jwt({ role: 'anon' }) });

// 1x1 PNG; the Storage API checks the declared type and the size, the bytes only have to round-trip.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const set = (tenant = A) => `${tenant}/${randomUUID()}`;

async function upload(who, path, { body = PNG, type = 'image/png', upsert = false } = {}) {
  const r = await fetch(`${STORAGE}/object/${BUCKET}/${path}`, { method: 'POST', headers: { ...auth(who), 'content-type': type, 'x-upsert': String(upsert) }, body });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function uploadSet(who, path, sizes = SIZES) {
  for (const size of sizes) assert.equal((await upload(who, `${path}-${size}.png`)).status, 200, `upload ${size} as ${who}`);
}
async function download(who, path) {
  const r = await fetch(`${STORAGE}/object/authenticated/${BUCKET}/${path}`, { headers: auth(who) });
  return { status: r.status, type: r.headers.get('content-type'), bytes: Buffer.from(await r.arrayBuffer()) };
}
async function remove(who, paths) {
  const r = await fetch(`${STORAGE}/object/${BUCKET}`, { method: 'DELETE', headers: { ...auth(who), 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: paths }) });
  assert.equal(r.status, 200, `remove as ${who}`);
  return (await r.json()).map(o => o.name).sort();
}
async function list(who, tenant = A) {
  const r = await fetch(`${STORAGE}/object/list/${BUCKET}`, { method: 'POST', headers: { ...auth(who), 'content-type': 'application/json' }, body: JSON.stringify({ prefix: tenant, limit: 100 }) });
  assert.equal(r.status, 200);
  return (await r.json()).map(o => `${tenant}/${o.name}`).sort();
}
async function rpc(who, fn, args) {
  const r = await fetch(`${REST}/rpc/${fn}`, { method: 'POST', headers: { ...auth(who), 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const setIcon = (who, path, tenant = A) => rpc(who, 'set_tenant_icon_v1', { p_tenant_id: tenant, p_path: path, p_source: 'api' });
const getIcon = (who, tenant = A) => rpc(who, 'get_tenant_icon_v1', { p_tenant_id: tenant });
const refused = (r, label) => assert.ok(r.status >= 400, `${label} should be refused, got ${r.status} ${JSON.stringify(r.body)}`);
const files = path => SIZES.map(size => `${path}-${size}.png`).sort();
const pass = line => console.log(`PASS ${line}`);

async function active() {
  // H-01 uploads: owners and admins into their own folder only, with the fixed name pattern.
  const first = set();
  await uploadSet('owner', first);
  assert.equal((await upload('admin', `${set()}-512.png`)).status, 200, 'admin upload');
  for (const who of ['staff', 'kitchen', 'driver', 'otherAdmin', null]) refused(await upload(who, `${set()}-512.png`), `upload as ${who ?? 'anon'}`);
  refused(await upload('owner', `${set(B)}-512.png`), 'upload into another restaurant');
  refused(await upload('owner', `${A}/favicon.png`), 'free file name');
  refused(await upload('owner', `${set()}-64.png`), 'other size');
  pass('H-01 only owners and admins upload, only into their own folder and as <uuid>-<32|180|192|512>.png');

  // H-02 the bucket refuses SVG, WebP, files over 1 MB and overwriting an existing file.
  const svg = await upload('owner', `${set()}-512.png`, { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
  refused(svg, 'svg content type'); assert.match(JSON.stringify(svg.body), /mime/i);
  refused(await upload('owner', `${set()}-512.png`, { type: 'image/webp' }), 'webp');
  const big = await upload('owner', `${set()}-512.png`, { body: Buffer.alloc(1048577, 1) });
  refused(big, '1 MB + 1 byte'); assert.match(JSON.stringify(big.body), /size|exceed/i);
  refused(await upload('owner', `${first}-512.png`, { upsert: true }), 'overwrite');
  pass('H-02 SVG, WebP, files over 1 MB and overwrites are refused by Storage');

  // Clean the folder for the next checks (unused files only).
  await remove('owner', (await list('owner')).filter(name => !name.startsWith(first)));

  // H-03 the owner sets the icon through the RPC; every member reads and downloads it; the Workers' service role
  // reads it; another restaurant and anon do not.
  const setResult = await setIcon('owner', first);
  assert.equal(setResult.status, 200, JSON.stringify(setResult.body));
  assert.equal(setResult.body.path, first); assert.deepEqual(setResult.body.sizes, SIZES); assert.equal(setResult.body.bytes, PNG.length);
  for (const who of ['owner', 'admin', 'staff', 'kitchen', 'driver', 'service']) {
    if (who !== 'service') assert.equal((await getIcon(who)).body.path, first, `get as ${who}`);
    const file = await download(who, `${first}-180.png`);
    assert.equal(file.status, 200, `download as ${who}`); assert.deepEqual(file.bytes, PNG); assert.equal(file.type, 'image/png');
  }
  refused(await download('otherAdmin', `${first}-32.png`), 'download by another restaurant'); refused(await download(null, `${first}-32.png`), 'anonymous download');
  refused(await getIcon('otherAdmin'), 'get by another restaurant');
  for (const who of ['staff', 'kitchen', 'driver', 'otherAdmin']) assert.equal((await setIcon(who, null)).status, 403, `set as ${who}`);
  pass('H-03 owner sets the icon via RPC; every member and the service role download it; others and anon cannot');

  // H-04 the current icon's files cannot be deleted; replacing it frees the old set, which owners and admins delete.
  assert.deepEqual(await remove('owner', files(first)), [], 'current icon deleted');
  const second = set();
  await uploadSet('admin', second, [512]);
  const replaced = await setIcon('admin', second);
  assert.equal(replaced.body.replacedPath, first); assert.deepEqual(replaced.body.sizes, [512]);
  assert.deepEqual(await remove('staff', files(first)), [], 'staff deleted a file');
  assert.deepEqual(await remove('otherAdmin', files(first)), [], 'other restaurant deleted a file');
  assert.deepEqual(await remove('owner', files(first)), files(first));
  const cleared = await setIcon('owner', null);
  assert.equal(cleared.body.path, null); assert.equal(cleared.body.replacedPath, second);
  assert.deepEqual(await remove('owner', [`${second}-512.png`]), [`${second}-512.png`]);
  pass('H-04 the current icon is protected; replace and remove free the old set, which only owners and admins delete');

  // H-05 at most 20 files per restaurant folder; deleting unused files makes room again.
  let names = await list('owner');
  while (names.length < 20) { assert.equal((await upload('owner', `${set()}-512.png`)).status, 200); names = await list('owner'); }
  refused(await upload('owner', `${set()}-512.png`), 'file 21');
  assert.equal((await remove('owner', names)).length, 20);
  const final = set();
  await uploadSet('owner', final);
  assert.equal((await setIcon('owner', final)).status, 200);
  pass('H-05 a restaurant folder holds at most 20 files; deleting unused ones makes room');
}

async function suspended() {
  // H-06 a suspended restaurant keeps its icon (the Worker still reads it), but nothing can be uploaded, set or deleted.
  const current = (await getIcon('kitchen')).body.path;
  assert.ok(current, 'icon set before suspension');
  assert.equal((await download('kitchen', `${current}-32.png`)).status, 200);
  assert.equal((await getIcon('owner')).body.canEdit, false);
  refused(await upload('owner', `${set()}-512.png`), 'upload while suspended');
  assert.equal((await setIcon('owner', null)).status, 403, 'remove while suspended');
  pass('H-06 suspended restaurant: icon still shown, no upload, change or removal');
}

await ({ active, suspended })[process.argv[2]]();
