// "Drucker" integration (docs/EPSON_NETZDRUCK.md): printer states, the card status, job actions and labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const model = await loadModule('../src/printerModel.ts');
const NOW = Date.parse('2026-10-28T12:00:00Z');
const ago = s => new Date(NOW - s * 1000).toISOString();
const printer = (over = {}) => ({ id: 'p1', label: 'Theke', model: 'tm_m30ii_h', paperWidthMm: 80, transport: 'sdp', sdpId: 'kp0123456789ab', enabled: true,
  lastSeenAt: null, lastResponseCode: null, lastResponseAt: null, createdAt: ago(3600), ...over });

test('printer badge: online within a minute of its last poll, offline after, never connected, disabled', () => {
  assert.deepEqual(model.printerBadge(printer({ lastSeenAt: ago(20) }), NOW), { label: 'Online', tone: 'ok' });
  assert.deepEqual(model.printerBadge(printer({ lastSeenAt: ago(60) }), NOW), { label: 'Online', tone: 'ok' });
  assert.deepEqual(model.printerBadge(printer({ lastSeenAt: ago(61) }), NOW), { label: 'Offline, zuletzt vor 1 Min.', tone: 'danger' });
  assert.deepEqual(model.printerBadge(printer(), NOW), { label: 'Noch nie verbunden', tone: 'warn' });
  assert.deepEqual(model.printerBadge(printer({ enabled: false, lastSeenAt: ago(5) }), NOW), { label: 'Deaktiviert', tone: 'neutral' });
  assert.equal(model.formatSeen(ago(10), NOW), 'gerade eben');
  assert.equal(model.formatSeen(ago(600), NOW), 'vor 10 Min.');
});

test('card status: none, all online, one offline, none ever seen; disabled printers do not count', () => {
  assert.equal(model.printersCardStatus(null, NOW), 'Nicht verbunden');
  assert.equal(model.printersCardStatus({ printers: [printer({ enabled: false, lastSeenAt: ago(5) })] }, NOW), 'Nicht verbunden');
  assert.equal(model.printersCardStatus({ printers: [printer({ lastSeenAt: ago(5) }), printer({ id: 'p2', enabled: false })] }, NOW), 'Verbunden');
  assert.equal(model.printersCardStatus({ printers: [printer({ lastSeenAt: ago(5) }), printer({ id: 'p2', lastSeenAt: ago(900) })] }, NOW), 'Handlungsbedarf');
  assert.equal(model.printersCardStatus({ printers: [printer()] }, NOW), 'Einrichtung ausstehend');
});

test('jobs: retry for failed and dropped, cancel while waiting, nothing while in the printer or printed; titles and labels', () => {
  assert.deepEqual(model.jobActions({ status: 'failed' }), ['retry']);
  assert.deepEqual(model.jobActions({ status: 'cancelled' }), ['retry']);
  assert.deepEqual(model.jobActions({ status: 'pending' }), ['cancel']);
  assert.deepEqual(model.jobActions({ status: 'leased' }), []);
  assert.deepEqual(model.jobActions({ status: 'printed' }), []);
  assert.equal(model.jobTitle({ receiptType: 'kitchen', orderNumber: 128 }), 'Küchenbon · Bestellung Nr. 128');
  assert.equal(model.jobTitle({ receiptType: 'test', orderNumber: null }), 'Testdruck');
  assert.deepEqual(model.RECEIPT_TYPES.map(t => [t.value, t.label]), [['theke_fiscal', 'Theke-Beleg'], ['online_fiscal', 'Online-Kassenbeleg'], ['kitchen', 'Küchenbon']]);
  assert.deepEqual(Object.keys(model.JOB_STATUS), ['pending', 'leased', 'printed', 'failed', 'cancelled']);
});

test('setup data: the SDP URL on this admin, 5 s interval, only enabled printers are assignable', () => {
  assert.equal(model.sdpUrl('https://admin.koefteman.example'), 'https://admin.koefteman.example/api/print/sdp');
  assert.equal(model.sdpUrl('https://test-admin.koefteman.example/'), 'https://test-admin.koefteman.example/api/print/sdp');
  assert.equal(model.POLL_SECONDS, 5);
  assert.deepEqual(model.assignablePrinters({ printers: [printer(), printer({ id: 'p2', enabled: false })] }).map(p => p.id), ['p1']);
  assert.deepEqual(model.PAPER_OPTIONS.map(o => o.value), ['80', '58']);
});

test('assignments notice: active assignment, server print without tablet, PassPRNT only with open tablet', () => {
  assert.match(model.ASSIGNMENTS_NOTICE, /Zuordnung ist aktiv/);
  assert.match(model.ASSIGNMENTS_NOTICE, /Online-Kassenbelege und Küchenbons druckt der Server auch ohne offenes Tablet/);
  assert.match(model.ASSIGNMENTS_NOTICE, /PassPRNT ist nur Rückfall, solange ein Tablet offen ist/);
  assert.match(model.ASSIGNMENTS_NOTICE, /docs\/EPSON_NETZDRUCK\.md/);
  assert.doesNotMatch(model.ASSIGNMENTS_NOTICE, /vorerst/);
});
