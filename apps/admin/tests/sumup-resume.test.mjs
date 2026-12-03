// SumUp Solo checkout survives a Theke remount (sessionStorage per tenant): the open key resumes, a second checkout is
// refused while one may still charge or has charged, a paid checkout is booked at most once, and an unbound checkout
// becomes "unklar" after the grace time instead of freezing the Theke. Pure model used by Counter.tsx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const resume = await loadModule('../src/sumupResume.ts');

const TENANT = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER_TENANT = 'aaaaaaaa-0000-4000-8000-00000000000b';
const KEY = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const KEY_2 = 'bbbbbbbb-0000-4000-8000-0000000000b2';
const LINE = {
  key: 'c-1', productId: 'p-1', name: 'Köfte-Teller', quantity: 2, optionIds: [], componentOptions: [],
  preparationNote: '', unitCents: 750, isMenu: false, isFree: false, taxRate: 7,
};

function memoryStore() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function entry(overrides = {}) {
  return {
    tenantId: TENANT, idempotencyKey: KEY, phase: 'pending', amountCents: 1500, startedAt: 1_000,
    cart: [LINE], name: 'Ali', phone: '', notes: 'scharf', when: 'now', ...overrides,
  };
}

test('stored checkout round-trips per tenant with its order; malformed or foreign entries are ignored', () => {
  const store = memoryStore();
  assert.equal(resume.readReaderResume(TENANT, store), null);
  assert.equal(resume.writeReaderResume(entry(), store), true);
  assert.deepEqual(resume.readReaderResume(TENANT, store), entry());
  assert.equal(resume.readReaderResume(OTHER_TENANT, store), null);

  store.setItem(`koefteman-theke-sumup:${TENANT}`, '{not json');
  assert.equal(resume.readReaderResume(TENANT, store), null);
  store.setItem(`koefteman-theke-sumup:${TENANT}`, JSON.stringify(entry({ idempotencyKey: 'not-a-uuid' })));
  assert.equal(resume.readReaderResume(TENANT, store), null);
  store.setItem(`koefteman-theke-sumup:${TENANT}`, JSON.stringify(entry({ phase: 'weird' })));
  assert.equal(resume.readReaderResume(TENANT, store), null);
  store.setItem(`koefteman-theke-sumup:${TENANT}`, JSON.stringify(entry({ cart: [{ name: 1 }] })));
  assert.equal(resume.readReaderResume(TENANT, store), null);
  store.setItem(`koefteman-theke-sumup:${OTHER_TENANT}`, JSON.stringify(entry()));
  assert.equal(resume.readReaderResume(OTHER_TENANT, store), null, 'tenant id inside the entry must match');

  resume.writeReaderResume(entry(), store);
  resume.clearReaderResume(TENANT, store);
  assert.equal(resume.readReaderResume(TENANT, store), null);
  // No storage (private mode, tests): nothing breaks, nothing is resumed.
  assert.equal(resume.readReaderResume(TENANT, null), null);
  assert.equal(resume.writeReaderResume(entry(), null), false);
});

test('phase updates never overwrite a different key', () => {
  const store = memoryStore();
  resume.writeReaderResume(entry(), store);
  resume.updateReaderResumePhase(TENANT, KEY_2, 'failed', store);
  assert.equal(resume.readReaderResume(TENANT, store).phase, 'pending');
  resume.updateReaderResumePhase(TENANT, KEY, 'unclear', store);
  assert.equal(resume.readReaderResume(TENANT, store).phase, 'unclear');
});

test('a pending, booking, paid or unclear checkout blocks a second Solo checkout; failed does not', () => {
  for (const phase of ['pending', 'booking', 'paid_unbooked', 'unclear']) {
    assert.equal(resume.blocksNewCheckout(entry({ phase }), KEY_2), true, phase);
    assert.equal(resume.blocksNewCheckout(entry({ phase }), KEY), false, `${phase}: same key resumes`);
  }
  assert.equal(resume.blocksNewCheckout(entry({ phase: 'failed' }), KEY_2), false);
  assert.equal(resume.blocksNewCheckout(null, KEY_2), false);
});

test('remount resume: book only a paid checkout whose booking never started', () => {
  const now = 100_000;
  assert.equal(resume.resumeAction(entry(), { status: 'successful', bound: true }, now), 'book');
  assert.equal(resume.resumeAction(entry({ phase: 'failed' }), { status: 'successful', bound: true }, now), 'book');
  assert.equal(resume.resumeAction(entry({ phase: 'booking' }), { status: 'successful', bound: true }, now), 'manual');
  assert.equal(resume.resumeAction(entry({ phase: 'paid_unbooked' }), null, now), 'manual');
  assert.equal(resume.resumeAction(entry(), { status: 'pending', bound: true }, now), 'poll');
  assert.equal(resume.resumeAction(entry(), null, now), 'poll', 'status unknown: keep the key and poll');
  assert.equal(resume.resumeAction(entry(), { status: 'cancelled', bound: true }, now), 'terminal');
  assert.equal(resume.resumeAction(entry(), { status: 'failed', bound: true }, now), 'terminal');
  assert.equal(resume.resumeAction(entry({ phase: 'unclear' }), null, now), 'unclear');
  assert.equal(resume.resumeAction(entry({ phase: 'unclear' }), { status: 'pending', bound: true }, now), 'unclear');
});

test('unbound pending checkout turns unklar after the grace time, never before', () => {
  const started = 1_000;
  const grace = resume.UNBOUND_UNCLEAR_MS;
  assert.equal(resume.isUnboundUnclear({ status: 'pending', bound: false }, started, started + grace - 1), false);
  assert.equal(resume.isUnboundUnclear({ status: 'pending', bound: false }, started, started + grace), true);
  assert.equal(resume.isUnboundUnclear({ status: 'pending', bound: true }, started, started + grace * 10), false);
  assert.equal(resume.isUnboundUnclear({ status: 'pending' }, started, started + grace * 10), false, 'older Worker without flag');
  assert.equal(resume.isUnboundUnclear({ status: 'successful', bound: false }, started, started + grace), false);
  assert.equal(resume.resumeAction(entry({ startedAt: started }), { status: 'pending', bound: false }, started + grace), 'unclear');
  assert.equal(resume.resumeAction(entry({ startedAt: started }), { status: 'pending', bound: false }, started + 10), 'poll');
});

test('booking claim: the second Theke instance for the same paid key never books again', () => {
  const store = memoryStore();
  resume.writeReaderResume(entry(), store);
  assert.equal(resume.claimReaderBooking(TENANT, KEY, store), true);
  assert.equal(resume.readReaderResume(TENANT, store).phase, 'booking');
  assert.equal(resume.claimReaderBooking(TENANT, KEY, store), false);
  resume.updateReaderResumePhase(TENANT, KEY, 'paid_unbooked', store);
  assert.equal(resume.claimReaderBooking(TENANT, KEY, store), false);
  // No stored entry (storage unavailable or cleared): the in-memory flow decides alone.
  assert.equal(resume.claimReaderBooking(TENANT, KEY, memoryStore()), true);
  assert.equal(resume.claimReaderBooking(TENANT, KEY, null), true);
});

test('any pending checkout turns unklar 2 minutes after its start, bound or not, even with SumUp unreachable', () => {
  const started = 1_000;
  const cap = resume.PENDING_UNCLEAR_MS;
  assert.equal(cap, 120_000);
  assert.equal(resume.isPastPendingCap(started, started + cap - 1), false);
  assert.equal(resume.isPastPendingCap(started, started + cap), true);
  const e = entry({ startedAt: started });
  assert.equal(resume.resumeAction(e, { status: 'pending', bound: true }, started + cap - 1), 'poll');
  assert.equal(resume.resumeAction(e, { status: 'pending', bound: true }, started + cap), 'unclear');
  assert.equal(resume.resumeAction(e, null, started + cap - 1), 'poll', 'status unknown before the cap: keep polling');
  assert.equal(resume.resumeAction(e, null, started + cap), 'unclear', 'status unknown after the cap');
  // The unbound 30 s rule still applies before the cap.
  assert.equal(resume.resumeAction(e, { status: 'pending', bound: false }, started + resume.UNBOUND_UNCLEAR_MS), 'unclear');
  // SumUp-confirmed outcomes before the checkout turned unklar still win.
  assert.equal(resume.resumeAction(e, { status: 'successful', bound: true }, started + cap), 'book');
  assert.equal(resume.resumeAction(e, { status: 'cancelled', bound: true }, started + cap), 'terminal');
});

test('unklar is never booked automatically and keeps its key: a new Karte resumes it instead of a new checkout', () => {
  const store = memoryStore();
  const unclear = entry({ phase: 'unclear', startedAt: 1_000 });
  assert.equal(resume.resumeAction(unclear, { status: 'successful', bound: true }, 500_000), 'unclear');
  assert.equal(resume.resumeAction(unclear, { status: 'failed', bound: true }, 500_000), 'unclear');
  resume.writeReaderResume(unclear, store);
  assert.equal(resume.blocksNewCheckout(resume.readReaderResume(TENANT, store), KEY_2), true);
  // Resuming the same key keeps its original start, so the cap applies at once again.
  resume.updateReaderResumePhase(TENANT, KEY, 'pending', store);
  const resumed = resume.readReaderResume(TENANT, store);
  assert.equal(resumed.startedAt, 1_000);
  assert.equal(resume.resumeAction(resumed, { status: 'pending', bound: true }, 500_000), 'unclear');
});

test('the cart is frozen while a Solo key is held and editable again once the key is released', () => {
  assert.equal(resume.cartEditable(KEY), false);
  assert.equal(resume.cartEditable(null), true);
  assert.equal(resume.cartEditable(''), true);
});

test('a Solo success is booked only with the amount that key charged; any other or unknown amount goes manual', () => {
  assert.equal(resume.paidAmountMatches(1500, 1500), true);
  assert.equal(resume.paidAmountMatches(1500, 1800), false, 'cart edited after the checkout started');
  assert.equal(resume.paidAmountMatches(undefined, 1500), false, 'amount unknown');
  assert.equal(resume.paidAmountMatches('1500', 1500), false);
  assert.equal(resume.paidAmountMatches(1500.5, 1500), false);
});

test('a held key has an exit when the Solo status cannot be checked, but a live checkout is never released', () => {
  // Key held, theke-status unavailable or Cloud API switched off: the Solo sheet of the held key still shows.
  assert.equal(resume.showsSoloSheet(false, KEY), true);
  // Unclear or terminal: release possible, then the key is gone, the cart is editable and the Lite flow returns.
  for (const phase of ['unclear', 'failed', 'cancelled', 'timeout']) {
    assert.equal(resume.canReleaseHeldKey(phase), true, phase);
  }
  assert.equal(resume.cartEditable(null), true);
  assert.equal(resume.showsSoloSheet(false, null), false);
  // A checkout that may still be live (it turns unclear at the 2-minute cap) or has been paid: no release.
  for (const phase of ['waiting', 'starting', 'idle', 'success', 'paid_unbooked']) {
    assert.equal(resume.canReleaseHeldKey(phase), false, phase);
  }
  assert.equal(resume.cartEditable(KEY), false);
  assert.equal(resume.showsSoloSheet(true, null), true);
});

test('a checkout start that threw is unconfirmed: polled with its key, never releasable until status or the cap decides', () => {
  const started = 1_000;
  // POST /api/sumup/checkout threw (network drop or timeout after the Worker created the checkout).
  assert.equal(resume.startAction(null), 'poll');
  assert.equal(resume.canReleaseHeldKey('waiting'), false, 'polling the same key offers no release');
  // Server-confirmed start answers keep their meaning.
  assert.equal(resume.startAction({ status: 'pending' }), 'poll');
  assert.equal(resume.startAction({ status: 'successful' }), 'book');
  assert.equal(resume.startAction({ status: 'failed' }), 'terminal');
  assert.equal(resume.startAction({ status: 'cancelled' }), 'terminal');
  // Status unreachable: keep waiting, then the 2-minute cap makes it unclear (releasable after checking the Solo).
  assert.equal(resume.statusErrorAction(undefined, started, started + 1_000), 'wait');
  assert.equal(resume.statusErrorAction('network', started, started + resume.PENDING_UNCLEAR_MS - 1), 'wait');
  assert.equal(resume.statusErrorAction(undefined, started, started + resume.PENDING_UNCLEAR_MS), 'unclear');
  assert.equal(resume.canReleaseHeldKey('unclear'), true);
  // Status says the checkout does not exist: the create never happened, a confirmed non-start.
  assert.equal(resume.statusErrorAction('not_found', started, started + 1_000), 'terminal');
  assert.equal(resume.canReleaseHeldKey('failed'), true);
});
