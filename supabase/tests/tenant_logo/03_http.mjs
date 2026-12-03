// Tenant logo checks over HTTP, the way the admin UI (supabase-js) and API/AI clients reach them: the real
// Storage API for the files and PostgREST for the RPCs, each with a member's JWT. Runs inside the Storage API
// container (Node, no internet). Phase "active" runs first; run.sh then suspends the restaurant and runs "suspended".
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';

const STORAGE = 'http://localhost:5000';
const REST = process.env.LOGO_TEST_REST_URL;
const SECRET = process.env.AUTH_JWT_SECRET;
const BUCKET = 'tenant-logos';
const A = '7e100000-0000-4000-8000-000000000001', B = '7e100000-0000-4000-8000-000000000002';
const users = {
  owner: '7e100000-0000-4000-8000-0000000000a1', admin: '7e100000-0000-4000-8000-0000000000a2', staff: '7e100000-0000-4000-8000-0000000000a3',
  kitchen: '7e100000-0000-4000-8000-0000000000a4', driver: '7e100000-0000-4000-8000-0000000000a5', otherAdmin: '7e100000-0000-4000-8000-0000000000b1',
};

const b64url = value => Buffer.from(value).toString('base64url');
function jwt(sub) {
  const payload = sub ? { sub, role: 'authenticated', aud: 'authenticated' } : { role: 'anon' };
  const body = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 600 }))}`;
  return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
}
const auth = who => ({ authorization: `Bearer ${jwt(who && users[who])}`, apikey: jwt() });

// 1x1 PNG; the Storage API checks the declared type and the size, the bytes only have to round-trip.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const name = (tenant = A, ext = 'png') => `${tenant}/${randomUUID()}.${ext}`;

async function upload(who, path, { body = PNG, type = 'image/png', upsert = false } = {}) {
  const r = await fetch(`${STORAGE}/object/${BUCKET}/${path}`, { method: 'POST', headers: { ...auth(who), 'content-type': type, 'x-upsert': String(upsert) }, body });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function download(who, path) {
  const r = await fetch(`${STORAGE}/object/authenticated/${BUCKET}/${path}`, { headers: auth(who) });
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) };
}
async function remove(who, paths) {
  const r = await fetch(`${STORAGE}/object/${BUCKET}`, { method: 'DELETE', headers: { ...auth(who), 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: paths }) });
  assert.equal(r.status, 200, `remove as ${who}`);
  return (await r.json()).map(o => o.name);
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
const setLogo = (who, path, tenant = A) => rpc(who, 'set_tenant_logo_v1', { p_tenant_id: tenant, p_path: path, p_source: 'api' });
const getLogo = (who, tenant = A) => rpc(who, 'get_tenant_logo_v1', { p_tenant_id: tenant });
const refused = (r, label) => assert.ok(r.status >= 400, `${label} should be refused, got ${r.status} ${JSON.stringify(r.body)}`);
const pass = line => console.log(`PASS ${line}`);

async function active() {
  // H-01 uploads: owners and admins into their own folder only, with the fixed name pattern.
  const first = name();
  assert.equal((await upload('owner', first)).status, 200, 'owner upload');
  assert.equal((await upload('admin', name(A, 'jpg'), { type: 'image/jpeg' })).status, 200, 'admin upload');
  for (const who of ['staff', 'kitchen', 'driver', 'otherAdmin', null]) refused(await upload(who, name()), `upload as ${who ?? 'anon'}`);
  refused(await upload('owner', name(B)), 'upload into another restaurant');
  refused(await upload('owner', `${A}/logo.png`), 'free file name');
  refused(await upload('owner', `${A}/${randomUUID()}.svg`, { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') }), 'svg name');
  pass('H-01 only owners and admins upload, only into their own folder and as <uuid>.png|jpg|webp');

  // H-02 the bucket refuses other types, files over 512 KB and overwriting an existing file.
  const svg = await upload('owner', name(), { type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
  refused(svg, 'svg content type'); assert.match(JSON.stringify(svg.body), /mime/i);
  const big = await upload('owner', name(), { body: Buffer.alloc(524289, 1) });
  refused(big, '512 KB + 1 byte'); assert.match(JSON.stringify(big.body), /size|exceed/i);
  assert.equal((await upload('owner', name(), { body: Buffer.alloc(524288, 1) })).status, 200, 'exactly 512 KB');
  refused(await upload('owner', first, { upsert: true }), 'overwrite');
  pass('H-02 SVG, files over 512 KB and overwrites are refused by Storage; 512 KB exactly is accepted');

  // H-03 the owner sets the logo through the RPC; every member of the restaurant reads and downloads it, nobody else.
  const set = await setLogo('owner', first);
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.path, first); assert.equal(set.body.mimeType, 'image/png'); assert.equal(set.body.bytes, PNG.length);
  for (const who of ['owner', 'admin', 'staff', 'kitchen', 'driver']) {
    assert.equal((await getLogo(who)).body.path, first, `get as ${who}`);
    const file = await download(who, first);
    assert.equal(file.status, 200, `download as ${who}`); assert.deepEqual(file.bytes, PNG);
  }
  refused(await download('otherAdmin', first), 'download by another restaurant'); refused(await download(null, first), 'anonymous download');
  refused(await getLogo('otherAdmin'), 'get by another restaurant');
  for (const who of ['staff', 'kitchen', 'driver', 'otherAdmin']) assert.equal((await setLogo(who, null)).status, 403, `set as ${who}`);
  pass('H-03 owner sets the logo via RPC; owner, admin, staff, kitchen and driver read and download it; others and anon cannot');

  // H-04 the current logo cannot be deleted; replacing it frees the old file, which owners and admins then delete.
  assert.deepEqual(await remove('owner', [first]), [], 'current logo deleted');
  const second = name(A, 'webp');
  assert.equal((await upload('admin', second, { type: 'image/webp' })).status, 200);
  const replaced = await setLogo('admin', second);
  assert.equal(replaced.body.replacedPath, first); assert.equal(replaced.body.path, second);
  assert.deepEqual(await remove('staff', [first]), [], 'staff deleted a file');
  assert.deepEqual(await remove('otherAdmin', [first]), [], 'other restaurant deleted a file');
  assert.deepEqual(await remove('owner', [first]), [first]);
  const cleared = await setLogo('owner', null);
  assert.equal(cleared.body.path, null); assert.equal(cleared.body.replacedPath, second);
  assert.deepEqual(await remove('owner', [second]), [second]);
  pass('H-04 the current logo is protected; replace and remove free the old file, which only owners and admins delete');

  // H-05 at most 10 files per restaurant folder; deleting unused files makes room again.
  let files = await list('owner');
  while (files.length < 10) { const p = name(); assert.equal((await upload('owner', p)).status, 200); files = await list('owner'); }
  refused(await upload('owner', name()), 'eleventh file');
  assert.equal((await remove('owner', files)).length, 10);
  const final = name();
  assert.equal((await upload('owner', final)).status, 200, 'upload after cleanup');
  assert.equal((await setLogo('owner', final)).status, 200);
  pass('H-05 a restaurant folder holds at most 10 files; deleting unused ones makes room');
}

async function suspended() {
  // H-06 a suspended restaurant keeps showing its logo, but nothing can be uploaded, set or deleted.
  const current = (await getLogo('kitchen')).body.path;
  assert.ok(current, 'logo set before suspension');
  assert.equal((await download('kitchen', current)).status, 200);
  assert.equal((await getLogo('owner')).body.canEdit, false);
  refused(await upload('owner', name()), 'upload while suspended');
  assert.equal((await setLogo('owner', null)).status, 403, 'remove while suspended');
  pass('H-06 suspended restaurant: logo still shown, no upload, change or removal');
}

await ({ active, suspended })[process.argv[2]]();
