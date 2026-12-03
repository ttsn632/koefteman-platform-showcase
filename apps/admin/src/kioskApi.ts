// Self-service kiosk routes of the admin Worker (docs/KIOSK.md, migration 202611301802_kiosk.sql).
//
// The kiosk (kueche.koefteman.example/kiosk) has no session: it proves itself with its kiosk token in the body. It may only
// pay for its own order on its own Solo:
//   POST /api/kiosk/checkout          {token, idempotencyKey, items, expectedTotalCents}: the database prices the cart
//                                     (kiosk_claim_checkout_v1) and that amount goes on the kiosk's Solo.
//   POST /api/kiosk/checkout/status   {token, idempotencyKey}: the status from SumUp; once SumUp confirms the payment the
//                                     order is booked from the priced lines (kiosk_complete_checkout_v1) and the answer
//                                     carries its number and the digital receipt's link.
//   POST /api/kiosk/checkout/cancel   {token, idempotencyKey}: stop the Solo ("Abbrechen" on the kiosk).
// A payment the kiosk left paid-but-unbooked or unclear shows at the Theke (desk roles, session):
//   POST /api/kiosk/checkout/resolve  {tenantId, kioskId, idempotencyKey}: the status from SumUp again; once paid the
//                                     order is booked like above; "not found" at SumUp is recorded (kiosk_checkout_gone_v1).
// The kiosk never sends an amount or marks anything paid. The same state machine as the Theke (sumupApi.ts).
// The Solo of a kiosk is paired and assigned only in the admin (owners/admins, admin host):
//   POST /api/kiosk/solo/pair         {tenantId, kioskId, pairingCode}: pair a Solo at SumUp, assign it to the kiosk.
//   POST /api/kiosk/solo/unpair       {tenantId, kioskId}: unpair it at SumUp, the kiosk takes no cards any more.
// The Theke's Solo (Integrationen → SumUp Solo) stays as it is.
import { SumUpError } from '@koefteman/integrations/sumup';
import {
  PAIRING, READER_ID, SUMUP_DESK_ROLES, SUMUP_MANAGER_ROLES, UUID, checkoutStatusRow, cancelCheckout, clientFor, loadCreds, publicStatus,
  startClaimedCheckout, sumupFailure, type CheckoutRow, type CheckoutTarget, type SumUpDeps, type SumUpEnv,
} from './sumupApi';

export { KIOSK_CHECKOUT_PATHS, type KioskCheckoutPath } from './kioskModel';
export const KIOSK_ADMIN_PATHS = ['/api/kiosk/solo/pair', '/api/kiosk/solo/unpair'] as const;

const TOKEN = /^[0-9a-f]{64}$/;
const MAX_LINES = 60;
type Session = { kioskId: string; tenantId: string; readerId: string | null; active: boolean };
type KioskRow = CheckoutRow & { orderNumber?: number | null };
type Completed = { orderId: string; orderNumber: number; receiptUrl: string | null };

// The hints of the database the kiosk can act on (kiosk_price_cart, kiosk_claim_checkout_v1).
const CART_HINTS: Record<string, { status: number; code: string; error: string }> = {
  price_changed: { status: 409, code: 'price_changed', error: 'Ein Preis hat sich geändert. Bitte prüfe deine Bestellung.' },
  product_coming_soon: { status: 409, code: 'cart_refused', error: 'Ein Artikel ist gerade nicht erhältlich.' },
  reader_not_ready: { status: 409, code: 'reader_not_ready', error: 'Kartenzahlung ist an diesem Kiosk gerade nicht möglich.' },
  idempotency_mismatch: { status: 409, code: 'idempotency_mismatch', error: 'Dieser Zahlungsversuch gehört zu einer anderen Bestellung.' },
  cart_too_large: { status: 400, code: 'cart_refused', error: 'Die Bestellung ist zu groß.' },
};

function rpcHint(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'hint' in error && typeof (error as { hint?: unknown }).hint === 'string'
    ? (error as { hint: string }).hint : undefined;
}
function rpcCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code : undefined;
}

export function createKioskRoutes(deps: SumUpDeps) {
  async function body(req: Request): Promise<Record<string, unknown> | null> {
    if (req.method !== 'POST') return null;
    const raw = await req.json().catch(() => null);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  }
  const unpaired = () => deps.json({ error: 'Dieser Kiosk ist nicht (mehr) gekoppelt.', code: 'kiosk_unpaired' }, 401, 'unauthorized', 'kiosk_unpaired');

  // The kiosk of a token. payment: a payment already running may finish on a kiosk disconnected in the last 15 minutes.
  async function session(env: SumUpEnv, token: unknown, payment: boolean): Promise<Session | null> {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;
    return deps.serviceRpcJson<Session | null>(env, 'kiosk_session_v1', { p_token: token, p_payment: payment });
  }

  // A kiosk's checkouts run on the Solo stored with the claim; only its own rows are found.
  const kioskTarget = (s: Session): CheckoutTarget => ({
    tenantId: s.tenantId,
    lookup: (env, key) => deps.serviceRpcJson<KioskRow | null>(env, 'kiosk_checkout_row_v1', { p_kiosk_id: s.kioskId, p_idempotency_key: key }),
    readerOf: (_creds, row) => row.readerId || null,
    cancelReason: 'cancelled_at_kiosk',
  });

  function cartFailure(error: unknown): Response {
    const hint = rpcHint(error);
    const known = hint ? CART_HINTS[hint] : undefined;
    if (known) return deps.json({ error: known.error, code: known.code }, known.status, 'invalid_input', `kiosk_${hint}`);
    // The shop's own refusals (an unavailable product, missing allergen information, an empty cart): the kiosk reloads
    // its catalogue and the customer checks the order.
    const code = rpcCode(error);
    if (code === '22023' || code === 'P0001') {
      return deps.json({ error: 'Ein Artikel ist gerade nicht erhältlich. Bitte prüfe deine Bestellung.', code: 'cart_refused' }, 409, 'invalid_input', 'kiosk_cart_refused');
    }
    return sumupFailure(deps, error);
  }

  async function kioskCheckoutStart(req: Request, env: SumUpEnv) {
    const b = await body(req);
    if (!b) return deps.json({ error: 'Ungültige Anfrage.', code: 'invalid_input' }, 400, 'invalid_input');
    const idempotencyKey = typeof b.idempotencyKey === 'string' ? b.idempotencyKey.trim() : '';
    const expected = b.expectedTotalCents;
    if (!UUID.test(idempotencyKey) || !Array.isArray(b.items) || b.items.length < 1 || b.items.length > MAX_LINES
        || (expected !== null && expected !== undefined && (!Number.isInteger(expected) || (expected as number) < 1))) {
      return deps.json({ error: 'Ungültige Bestellung.', code: 'invalid_input' }, 400, 'invalid_input');
    }
    try {
      const s = await session(env, b.token, false);
      if (!s) return unpaired();
      const creds = await loadCreds(deps, env, s.tenantId);
      if (!creds || !s.readerId || !READER_ID.test(s.readerId)) {
        const known = CART_HINTS.reader_not_ready;
        return deps.json({ error: known.error, code: known.code }, 409, 'invalid_input', 'kiosk_reader_not_ready');
      }
      let claimed: CheckoutRow & { rateLimited?: boolean; retryAfterSeconds?: number };
      try {
        claimed = await deps.serviceRpcJson(env, 'kiosk_claim_checkout_v1', {
          p_kiosk_id: s.kioskId, p_idempotency_key: idempotencyKey, p_items: b.items, p_expected_total_cents: expected ?? null,
        });
      } catch (error) {
        return cartFailure(error);
      }
      if (claimed.rateLimited) {
        const wait = Number.isInteger(claimed.retryAfterSeconds) && (claimed.retryAfterSeconds as number) > 0 ? claimed.retryAfterSeconds as number : 60;
        const response = deps.json({ error: 'Zu viele Bestellungen in kurzer Zeit. Bitte warte kurz.', code: 'rate_limited', retryAfterSeconds: wait }, 429, 'rate_limited', 'kiosk_order');
        response.headers.set('retry-after', String(wait));
        return response;
      }
      // The amount is the database's, never the kiosk's.
      const started = await startClaimedCheckout(deps, env, {
        tenantId: s.tenantId, idempotencyKey, amountCents: claimed.amountCents, currency: claimed.currency || 'EUR', creds,
        readerId: claimed.readerId || s.readerId, returnOrigin: null, description: 'Kiosk',
      }, claimed);
      return deps.json(publicStatus(started));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function kioskCheckoutStatus(req: Request, env: SumUpEnv) {
    const b = await body(req);
    const idempotencyKey = typeof b?.idempotencyKey === 'string' ? b.idempotencyKey.trim() : '';
    if (!b || !UUID.test(idempotencyKey)) return deps.json({ error: 'Ungültiger Checkout.', code: 'invalid_input' }, 400, 'invalid_input');
    try {
      const s = await session(env, b.token, true);
      if (!s) return unpaired();
      return await statusAndBook(env, s.kioskId, kioskTarget(s), idempotencyKey);
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  // The status from SumUp; once paid, the order from the priced lines (once; a repeated call returns the same order).
  // The kiosk's poll and the Theke's resolve both end here.
  async function statusAndBook(env: SumUpEnv, kioskId: string, target: CheckoutTarget, idempotencyKey: string) {
    const row = await checkoutStatusRow(deps, env, target, idempotencyKey) as KioskRow | null;
    if (!row) return deps.json({ error: 'Checkout nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'sumup_not_found');
    if (row.status !== 'successful') return deps.json(publicStatus(row));
    try {
      const done = await deps.serviceRpcJson<Completed>(env, 'kiosk_complete_checkout_v1', { p_kiosk_id: kioskId, p_idempotency_key: idempotencyKey });
      return deps.json({ ...publicStatus(row), booked: true, orderNumber: done.orderNumber, receiptUrl: done.receiptUrl ?? null });
    } catch (error) {
      // amount_mismatch never books (staff checks it); anything else is retried by the next poll or at the Theke.
      const problem = rpcHint(error) === 'amount_mismatch' ? 'amount_mismatch' : 'booking_failed';
      return deps.json({ ...publicStatus(row), booked: false, problem });
    }
  }

  // The Theke (desk roles, session): a kiosk payment of its business that the kiosk left paid-but-unbooked or unclear
  // (list_kiosk_checkout_issues_v1). Asks SumUp again and books the order once paid; never cancels or refunds.
  async function kioskCheckoutResolve(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_DESK_ROLES]);
    if (access instanceof Response) return access;
    const id = kioskId(access.body);
    const idempotencyKey = typeof access.body.idempotencyKey === 'string' ? access.body.idempotencyKey.trim() : '';
    if (!id || !UUID.test(idempotencyKey)) return deps.json({ error: 'Ungültiger Checkout.', code: 'invalid_input' }, 400, 'invalid_input');
    try {
      const target: CheckoutTarget = {
        tenantId: access.tenantId,
        lookup: async (e, key) => {
          const row = await deps.serviceRpcJson<KioskRow | null>(e, 'kiosk_checkout_row_v1', { p_kiosk_id: id, p_idempotency_key: key });
          return row && row.tenantId === access.tenantId ? row : null;
        },
        readerOf: (_creds, row) => row.readerId || null,
        cancelReason: 'cancelled_at_kiosk',
        onNotFound: async (e, key) => { await deps.serviceRpcJson(e, 'kiosk_checkout_gone_v1', { p_kiosk_id: id, p_idempotency_key: key }); },
      };
      return await statusAndBook(env, id, target, idempotencyKey);
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function kioskCheckoutCancel(req: Request, env: SumUpEnv) {
    const b = await body(req);
    const idempotencyKey = typeof b?.idempotencyKey === 'string' ? b.idempotencyKey.trim() : '';
    if (!b || !UUID.test(idempotencyKey)) return deps.json({ error: 'Ungültiger Checkout.', code: 'invalid_input' }, 400, 'invalid_input');
    try {
      const s = await session(env, b.token, true);
      if (!s) return unpaired();
      return await cancelCheckout(deps, env, kioskTarget(s), idempotencyKey);
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Admin: a kiosk's own Solo (owners and admins)
  // ---------------------------------------------------------------------------------------------
  const kioskId = (b: Record<string, unknown>) => (typeof b.kioskId === 'string' && UUID.test(b.kioskId) ? b.kioskId : '');
  function assignFailure(error: unknown): Response {
    const hint = rpcHint(error);
    if (hint === 'reader_of_theke') return deps.json({ error: 'Dieses Solo ist das Solo der Theke.', code: hint }, 409, 'invalid_input', `kiosk_${hint}`);
    if (hint === 'reader_of_other_kiosk') return deps.json({ error: 'Dieses Solo gehört schon zu einem anderen Kiosk.', code: hint }, 409, 'invalid_input', `kiosk_${hint}`);
    if (rpcCode(error) === 'P0002') return deps.json({ error: 'Kiosk nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'kiosk_not_found');
    return sumupFailure(deps, error);
  }

  async function kioskSoloPair(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    const id = kioskId(access.body);
    const pairingCode = typeof access.body.pairingCode === 'string' ? access.body.pairingCode.trim().toUpperCase() : '';
    if (!id || !PAIRING.test(pairingCode)) {
      return deps.json({ error: 'Ungültiger Pairing-Code.', code: 'invalid_input' }, 400, 'invalid_input');
    }
    try {
      const creds = await loadCreds(deps, env, access.tenantId);
      if (!creds) return deps.json({ error: 'SumUp ist nicht verbunden.', code: 'not_connected' }, 409, 'invalid_input', 'sumup_not_connected');
      const current = await deps.serviceRpcJson<{ id: string; readerId: string | null } | null>(env, 'kiosk_reader_of_v1', {
        p_tenant_id: access.tenantId, p_kiosk_id: id,
      });
      if (!current) return deps.json({ error: 'Kiosk nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'kiosk_not_found');
      if (current.readerId) {
        return deps.json({ error: 'Dieser Kiosk hat schon ein Solo. Bitte zuerst entkoppeln.', code: 'reader_assigned' }, 409, 'invalid_input', 'kiosk_reader_assigned');
      }
      const reader = await clientFor(deps, creds.apiKey).createReader(creds.merchantCode, pairingCode, 'Kiosk');
      try {
        const saved = await deps.serviceRpcJson<Record<string, unknown>>(env, 'kiosk_set_reader_v1', {
          p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_kiosk_id: id,
          p_reader_id: reader.id, p_reader_name: reader.name, p_reader_model: reader.deviceModel, p_source: access.source,
        });
        return deps.json(saved);
      } catch (error) {
        // Not assignable (the Theke's or another kiosk's Solo cannot be paired twice anyway): nothing stays half done.
        return assignFailure(error);
      }
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function kioskSoloUnpair(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    const id = kioskId(access.body);
    if (!id) return deps.json({ error: 'Ungültiger Kiosk.', code: 'invalid_input' }, 400, 'invalid_input');
    try {
      const current = await deps.serviceRpcJson<{ id: string; readerId: string | null } | null>(env, 'kiosk_reader_of_v1', {
        p_tenant_id: access.tenantId, p_kiosk_id: id,
      });
      if (!current) return deps.json({ error: 'Kiosk nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'kiosk_not_found');
      const creds = await loadCreds(deps, env, access.tenantId);
      if (current.readerId && creds) {
        try { await clientFor(deps, creds.apiKey).deleteReader(creds.merchantCode, current.readerId); }
        catch (error) {
          if (!(error instanceof SumUpError) || (error.kind !== 'not_found' && error.kind !== 'conflict')) throw error;
        }
      }
      const saved = await deps.serviceRpcJson<Record<string, unknown>>(env, 'kiosk_set_reader_v1', {
        p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_kiosk_id: id, p_reader_id: '',
        p_reader_name: null, p_reader_model: null, p_source: access.source,
      });
      return deps.json(saved);
    } catch (error) {
      return assignFailure(error);
    }
  }

  return {
    '/api/kiosk/checkout': kioskCheckoutStart,
    '/api/kiosk/checkout/status': kioskCheckoutStatus,
    '/api/kiosk/checkout/cancel': kioskCheckoutCancel,
    '/api/kiosk/checkout/resolve': kioskCheckoutResolve,
    '/api/kiosk/solo/pair': kioskSoloPair,
    '/api/kiosk/solo/unpair': kioskSoloUnpair,
  } as const;
}
