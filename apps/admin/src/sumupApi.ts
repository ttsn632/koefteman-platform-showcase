// SumUp Solo Cloud API routes for the admin Worker (docs/SUMUP.md). Credentials stay in Vault; Theke drives
// checkout start/status/cancel with an idempotency key so a double-tap never creates two payments. Manual
// "Karte bezahlt" remains when readerReady is false.
import {
  SumUpError, createSumUpClient, parseSumUpWebhook, sumupErrorMessage, type SumUpClient,
} from '@koefteman/integrations/sumup';

export type SumUpJson = (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;
export type SumUpAccess = {
  token: string; tenantId: string; userId: string; role: string; source: string; body: Record<string, unknown>;
};
export type SumUpAuthorize = (req: Request, env: SumUpEnv, roles: string[]) => Promise<SumUpAccess | Response>;
export type SumUpRpc = <T>(env: SumUpEnv, name: string, args: Record<string, unknown>) => Promise<T>;
export type SumUpEnv = {
  VITE_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  PAYMENT_MODE?: string;
};

export type CheckoutRow = {
  id: string; idempotencyKey: string; amountCents: number; currency: string; readerId: string;
  clientTransactionId: string | null; checkoutId: string | null; status: string; failureReason?: string | null;
  created?: boolean; tenantId?: string;
};

export type Creds = {
  merchantCode: string; apiKey: string; affiliateKey: string; affiliateAppId: string;
  readerId: string | null; readerName: string | null; readerModel: string | null; enabled: boolean;
};

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MERCHANT = /^[A-Za-z0-9]{4,32}$/;
const AFFILIATE_APP = /^[A-Za-z0-9._-]{3,200}$/;
// Current SumUp keys carry an underscore prefix: Affiliate Keys "sup_afk_…", Secret API Keys "sup_sk_…". The older
// formats (UUID-like hex affiliate keys, other API key tokens) still pass. Same bounds as save_sumup_credentials_v1.
const AFFILIATE_KEY = /^(?:sup_afk_[A-Za-z0-9_-]{8,120}|[0-9a-fA-F-]{8,128})$/;
const API_KEY = /^(?:sup_sk_[A-Za-z0-9_-]{13,505}|[A-Za-z0-9._~+/=-]{20,512})$/;
export const PAIRING = /^[A-Za-z0-9]{8,9}$/;
export const READER_ID = /^rdr_[A-Za-z0-9]{20,40}$/;

export const SUMUP_DESK_ROLES = ['owner', 'admin', 'staff', 'cashier', 'kitchen'] as const;
export const SUMUP_MANAGER_ROLES = ['owner', 'admin'] as const;

export type SumUpDeps = {
  json: SumUpJson;
  authorizeTenant: SumUpAuthorize;
  serviceRpcJson: SumUpRpc;
  upstreamError: (message: string, detail: unknown, status?: number) => Response;
  // The origin of the webhook SumUp reports to (return_url). null: no return_url (the kitchen host has no webhook; the
  // Theke's status poll asks SumUp itself).
  requestOrigin: (req: Request) => string | null;
  createClient?: (apiKey: string) => SumUpClient;
};

function str(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  return typeof v === 'string' ? v.trim() : '';
}

function bool(body: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = body[key];
  return typeof v === 'boolean' ? v : fallback;
}

export function publicStatus(row: CheckoutRow) {
  return {
    idempotencyKey: row.idempotencyKey,
    status: row.status,
    amountCents: row.amountCents,
    currency: row.currency,
    failureReason: row.status === 'successful' ? null : (row.failureReason ?? null),
    // Whether SumUp ids were stored. An unbound pending checkout cannot be checked at SumUp; the Theke marks it
    // "unklar" after a grace time instead of waiting forever (never booked automatically).
    bound: Boolean(row.checkoutId),
  };
}

export function sumupFailure(deps: SumUpDeps, error: unknown): Response {
  if (error instanceof SumUpError) {
    const message = sumupErrorMessage(error);
    if (error.kind === 'unauthorized') return deps.json({ error: message, code: 'invalid_credentials' }, 400, 'invalid_input', 'sumup_invalid_credentials');
    if (error.kind === 'forbidden') return deps.json({ error: message, code: 'forbidden' }, 400, 'invalid_input', 'sumup_forbidden');
    if (error.kind === 'not_found') return deps.json({ error: message, code: 'not_found' }, 404, 'invalid_input', 'sumup_not_found');
    if (error.kind === 'conflict') return deps.json({ error: message, code: 'reader_busy' }, 409, 'invalid_input', 'sumup_reader_busy');
    if (error.kind === 'validation') return deps.json({ error: message, code: 'rejected' }, 400, 'invalid_input', 'sumup_rejected');
    return deps.upstreamError(message, { name: `sumup_${error.code}` });
  }
  return deps.upstreamError('Vorübergehender Fehler bei SumUp. Bitte erneut versuchen.', error);
}

export function clientFor(deps: SumUpDeps, apiKey: string): SumUpClient {
  return (deps.createClient ?? ((key: string) => createSumUpClient({ apiKey: key })))(apiKey);
}

export async function loadCreds(deps: SumUpDeps, env: SumUpEnv, tenantId: string): Promise<Creds | null> {
  const row = await deps.serviceRpcJson<Creds | null>(env, 'sumup_credentials_v1', { p_tenant_id: tenantId });
  if (!row?.merchantCode || !row.apiKey || !row.affiliateKey || !row.affiliateAppId) return null;
  return row;
}

/** True for outages / 5xx / unknown; false for validation and other 4xx that will never succeed. */
function isRetryableBindError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true;
  const status = 'status' in error ? Number((error as { status: unknown }).status) : NaN;
  const code = 'code' in error && typeof (error as { code: unknown }).code === 'string'
    ? (error as { code: string }).code : '';
  if (code === '22023' || code === 'P0002' || code === '23505' || code === '42501') return false;
  if (Number.isFinite(status) && status >= 400 && status < 500 && status !== 429) return false;
  return true;
}

/** Persist SumUp ids after createCheckout. Retries transient failures only — permanent RPC errors must not spin. */
async function bindCheckoutIds(
  deps: SumUpDeps, env: SumUpEnv, tenantId: string, idempotencyKey: string,
  clientTransactionId: string, checkoutId: string | null,
): Promise<CheckoutRow> {
  for (;;) {
    try {
      return await deps.serviceRpcJson<CheckoutRow>(env, 'sumup_bind_checkout_v1', {
        p_tenant_id: tenantId,
        p_idempotency_key: idempotencyKey,
        p_client_transaction_id: clientTransactionId,
        p_checkout_id: checkoutId,
      });
    } catch (error) {
      if (!isRetryableBindError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

async function markCheckoutFailed(
  deps: SumUpDeps, env: SumUpEnv, tenantId: string, idempotencyKey: string, reason: string,
): Promise<void> {
  try {
    await deps.serviceRpcJson(env, 'sumup_set_checkout_status_v1', {
      p_tenant_id: tenantId,
      p_idempotency_key: idempotencyKey,
      p_status: 'failed',
      p_failure_reason: reason,
    });
  } catch { /* claim row may already be terminal */ }
}

function statusPayload(row: Record<string, unknown> | null) {
  const connected = row?.connected === true || row?.status === 'connected';
  const enabled = row?.enabled === true;
  const readerId = typeof row?.readerId === 'string' ? row.readerId : null;
  const readerReady = row?.readerReady === true || (connected && enabled && !!readerId);
  return {
    provider: 'sumup',
    status: connected ? 'connected' : 'not_connected',
    connected,
    enabled,
    merchantCode: typeof row?.merchantCode === 'string' ? row.merchantCode : null,
    affiliateAppId: typeof row?.affiliateAppId === 'string' ? row.affiliateAppId : null,
    readerId,
    readerName: typeof row?.readerName === 'string' ? row.readerName : null,
    readerModel: typeof row?.readerModel === 'string' ? row.readerModel : null,
    readerReady,
    verifiedAt: typeof row?.verified_at === 'string' ? row.verified_at : (typeof row?.verifiedAt === 'string' ? row.verifiedAt : null),
  };
}

// ---------------------------------------------------------------------------------------------
// The checkout state machine on a Solo, shared by the Theke (below) and the self-service kiosk (kioskApi.ts, docs/KIOSK.md):
// start a claimed checkout once, read its status from SumUp (never trusting a local terminal state while the Solo may
// still take the card), cancel only once SumUp confirms. Which Solo and which row: the CheckoutTarget.
// ---------------------------------------------------------------------------------------------
export type CheckoutTarget = {
  tenantId: string;
  // The claim row of a key (null: unknown, or not this target's).
  lookup: (env: SumUpEnv, idempotencyKey: string) => Promise<CheckoutRow | null>;
  // The Solo the checkout runs on: the business's (Theke) or the one stored with the row (kiosk).
  readerOf: (creds: Creds | null, row: CheckoutRow) => string | null;
  cancelReason: string;
  // SumUp answered "not found" for the checkout (optional; the kiosk's resolve route records it).
  onNotFound?: (env: SumUpEnv, idempotencyKey: string) => Promise<void>;
};

export type StartRequest = {
  tenantId: string; idempotencyKey: string; amountCents: number; currency: string; creds: Creds; readerId: string;
  // The origin SumUp reports to (return_url), or null for none.
  returnOrigin: string | null; description: string;
};

// After the claim: only the claim that created the row may call SumUp. Parallel/retry callers with an unbound pending
// row must not create a second Solo checkout — they wait for bind/status. Returns the row to answer with.
export async function startClaimedCheckout(deps: SumUpDeps, env: SumUpEnv, start: StartRequest, claimed: CheckoutRow): Promise<CheckoutRow> {
  const { tenantId, idempotencyKey, amountCents, currency, creds, readerId } = start;
  if (claimed.clientTransactionId || claimed.status !== 'pending' || claimed.created !== true) return claimed;
  const returnUrl = start.returnOrigin ? `${start.returnOrigin.replace(/\/+$/, '')}/api/sumup/webhook` : undefined;
  let created: { clientTransactionId: string; checkoutId: string | null };
  try {
    created = await clientFor(deps, creds.apiKey).createCheckout(creds.merchantCode, readerId, {
      amountCents,
      currency,
      affiliateAppId: creds.affiliateAppId,
      affiliateKey: creds.affiliateKey,
      foreignTransactionId: idempotencyKey,
      returnUrl,
      description: start.description,
    });
  } catch (error) {
    // A definitive SumUp rejection never started the Solo: release the claim so a new key is allowed.
    if (error instanceof SumUpError && !error.temporary) {
      await markCheckoutFailed(deps, env, tenantId, idempotencyKey, 'create_failed');
      throw error;
    }
    // Network / 5xx / unreadable answer: SumUp may have accepted the checkout. Keep the claim pending and
    // unbound (the Theke turns it "unklar"), stop the Solo best-effort, never allow a new key.
    try {
      await clientFor(deps, creds.apiKey).terminateCheckout(creds.merchantCode, readerId);
    } catch { /* best-effort */ }
    return claimed;
  }
  // Create succeeded: bind must persist before any response (transient retries only).
  let bound: CheckoutRow;
  try {
    bound = await bindCheckoutIds(deps, env, tenantId, idempotencyKey, created.clientTransactionId, created.checkoutId);
  } catch (error) {
    // Permanent bind rejection: stop Solo so an unbindable checkout does not keep charging.
    try {
      await clientFor(deps, creds.apiKey).terminateCheckout(creds.merchantCode, readerId);
    } catch { /* best-effort; unbound pending recovery is a separate product decision */ }
    throw error;
  }
  return { ...bound, status: bound.status || 'pending', amountCents, currency, readerId, failureReason: null };
}

// The status of a checkout as the caller may show it (null: not found). Asks SumUp while the row is not successful.
export async function checkoutStatusRow(deps: SumUpDeps, env: SumUpEnv, target: CheckoutTarget, idempotencyKey: string): Promise<CheckoutRow | null> {
  const tenantId = target.tenantId;
  let row = await target.lookup(env, idempotencyKey);
  if (!row) return null;
  if (row.status !== 'successful' && !row.checkoutId) {
    // Without Solo ids only create_failed (failed) is a confirmed non-start; cancelled/other
    // without ids must not unlock a new key — Solo may still be live after a bind orphan.
    if (row.status === 'failed' || row.status === 'pending') return row;
    return { ...row, status: 'pending', failureReason: null };
  }
  if (row.status !== 'successful' && row.checkoutId) {
    const creds = await loadCreds(deps, env, tenantId);
    const readerId = target.readerOf(creds, row);
    if (creds && readerId) {
      try {
        const remote = await clientFor(deps, creds.apiKey).getCheckout(creds.merchantCode, readerId, row.checkoutId);
        if (remote.status === 'successful') {
          row = await deps.serviceRpcJson<CheckoutRow>(env, 'sumup_set_checkout_status_v1', {
            p_tenant_id: tenantId,
            p_idempotency_key: idempotencyKey,
            p_status: 'successful',
            p_failure_reason: remote.paymentFailureReason,
          });
        } else if (remote.status === 'pending') {
          // Desk cancel/timeout may have marked terminal while Solo is still live — do not
          // let the Theke mint a new key; surface pending until SumUp finishes.
          return { ...row, status: 'pending', failureReason: null };
        } else if (row.status === 'pending') {
          const mapped = remote.status === 'cancelled' ? 'cancelled' : 'failed';
          row = await deps.serviceRpcJson<CheckoutRow>(env, 'sumup_set_checkout_status_v1', {
            p_tenant_id: tenantId,
            p_idempotency_key: idempotencyKey,
            p_status: mapped,
            p_failure_reason: remote.paymentFailureReason,
          });
        }
      } catch (error) {
        if (error instanceof SumUpError && error.kind === 'not_found') {
          // Checkout gone at SumUp — keep stored terminal / pending as-is.
          await target.onNotFound?.(env, idempotencyKey);
        } else if (row.status !== 'pending') {
          // Network/upstream unknown: never surface local cancelled/failed as authoritative
          // while Solo may still be pending/successful (blocks Theke from minting a new key).
          return { ...row, status: 'pending', failureReason: null };
        }
      }
    }
  }
  return row;
}

// Terminate on the Solo; the row turns cancelled only once SumUp confirms the checkout did not go through.
export async function cancelCheckout(deps: SumUpDeps, env: SumUpEnv, target: CheckoutTarget, idempotencyKey: string): Promise<Response> {
  const tenantId = target.tenantId;
  const row = await target.lookup(env, idempotencyKey);
  if (!row) return deps.json({ error: 'Checkout nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'sumup_not_found');
  if (row.status === 'successful') {
    return deps.json(publicStatus(row));
  }
  if (row.status !== 'pending') {
    return deps.json(publicStatus(row));
  }
  // Pending without Solo ids: create may have succeeded before bind — never write cancelled
  // (cancelled→successful is allowed later; a new key would double-charge).
  if (!row.checkoutId) {
    const credsUnbound = await loadCreds(deps, env, tenantId);
    const readerUnbound = target.readerOf(credsUnbound, row);
    if (credsUnbound && readerUnbound) {
      try {
        await clientFor(deps, credsUnbound.apiKey).terminateCheckout(credsUnbound.merchantCode, readerUnbound);
      } catch (error) {
        if (!(error instanceof SumUpError)) return sumupFailure(deps, error);
        if (error.kind !== 'conflict' && error.kind !== 'not_found' && error.kind !== 'validation') {
          return sumupFailure(deps, error);
        }
      }
    }
    return deps.json(publicStatus({ ...row, status: 'pending', failureReason: null }));
  }
  const creds = await loadCreds(deps, env, tenantId);
  const readerId = target.readerOf(creds, row);
  if (!creds || !readerId) {
    return deps.json(publicStatus({ ...row, status: 'pending', failureReason: null }));
  }
  try {
    await clientFor(deps, creds.apiKey).terminateCheckout(creds.merchantCode, readerId);
  } catch (error) {
    if (!(error instanceof SumUpError)) return sumupFailure(deps, error);
    // Conflict: Solo may still be taking payment — do not write cancelled.
    if (error.kind === 'conflict') {
      return deps.json(publicStatus({ ...row, status: 'pending', failureReason: null }));
    }
    if (error.kind !== 'not_found' && error.kind !== 'validation') {
      return sumupFailure(deps, error);
    }
  }
  // After terminate (or not_found/validation), confirm remote before marking cancelled.
  try {
    const remote = await clientFor(deps, creds.apiKey).getCheckout(creds.merchantCode, readerId, row.checkoutId);
    if (remote.status === 'successful') {
      const updated = await deps.serviceRpcJson<CheckoutRow>(env, 'sumup_set_checkout_status_v1', {
        p_tenant_id: tenantId,
        p_idempotency_key: idempotencyKey,
        p_status: 'successful',
        p_failure_reason: remote.paymentFailureReason,
      });
      return deps.json(publicStatus(updated));
    }
    if (remote.status === 'pending') {
      return deps.json(publicStatus({ ...row, status: 'pending', failureReason: null }));
    }
  } catch (error) {
    if (!(error instanceof SumUpError) || error.kind !== 'not_found') {
      return deps.json(publicStatus({ ...row, status: 'pending', failureReason: null }));
    }
  }
  const updated = await deps.serviceRpcJson<CheckoutRow>(env, 'sumup_set_checkout_status_v1', {
    p_tenant_id: tenantId,
    p_idempotency_key: idempotencyKey,
    p_status: 'cancelled',
    p_failure_reason: target.cancelReason,
  });
  return deps.json(publicStatus(updated));
}

export function createSumUpRoutes(deps: SumUpDeps) {
  async function sumupStatus(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    try {
      const theke = await deps.serviceRpcJson<Record<string, unknown>>(env, 'sumup_theke_status_v1', { p_tenant_id: access.tenantId });
      const creds = theke.connected ? await loadCreds(deps, env, access.tenantId).catch(() => null) : null;
      return deps.json(statusPayload({
        connected: theke.connected === true,
        enabled: creds?.enabled ?? theke.enabled === true,
        merchantCode: creds?.merchantCode ?? null,
        affiliateAppId: creds?.affiliateAppId ?? null,
        readerId: creds?.readerId ?? null,
        readerName: creds?.readerName ?? theke.readerName,
        readerModel: creds?.readerModel ?? theke.readerModel,
        readerReady: theke.readerReady === true,
      }));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupConnect(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    const merchantCode = str(access.body, 'merchantCode');
    const apiKey = str(access.body, 'apiKey');
    const affiliateKey = str(access.body, 'affiliateKey');
    const affiliateAppId = str(access.body, 'affiliateAppId') || 'de.koefteman.admin';
    // Names the first invalid field (labels as in SumUpSettings), never its value.
    const invalidField = !MERCHANT.test(merchantCode) ? 'Merchant Code'
      : !API_KEY.test(apiKey) ? 'API-Schlüssel'
        : !AFFILIATE_KEY.test(affiliateKey) ? 'Affiliate Key'
          : !AFFILIATE_APP.test(affiliateAppId) ? 'Affiliate App-ID' : null;
    if (invalidField) {
      return deps.json({ error: `${invalidField} hat ein ungültiges Format.`, code: 'invalid_input' }, 400, 'invalid_input');
    }
    try {
      const client = clientFor(deps, apiKey);
      await client.listReaders(merchantCode);
      const saved = await deps.serviceRpcJson<Record<string, unknown>>(env, 'save_sumup_credentials_v1', {
        p_actor_user_id: access.userId,
        p_tenant_id: access.tenantId,
        p_merchant_code: merchantCode,
        p_api_key: apiKey,
        p_affiliate_key: affiliateKey,
        p_affiliate_app_id: affiliateAppId,
        p_source: access.source,
      });
      return deps.json(statusPayload(saved));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupDisconnect(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    try {
      const cleared = await deps.serviceRpcJson<Record<string, unknown>>(env, 'clear_sumup_credentials_v1', {
        p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_source: access.source,
      });
      return deps.json(statusPayload(cleared));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupPair(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    const pairingCode = str(access.body, 'pairingCode').toUpperCase();
    const name = str(access.body, 'name') || 'Theke';
    if (!PAIRING.test(pairingCode) || name.length > 200) {
      return deps.json({ error: 'Ungültiger Pairing-Code oder Name.', code: 'invalid_input' }, 400, 'invalid_input');
    }
    try {
      const creds = await loadCreds(deps, env, access.tenantId);
      if (!creds) return deps.json({ error: 'SumUp ist nicht verbunden.', code: 'not_connected' }, 409, 'invalid_input', 'sumup_not_connected');
      const reader = await clientFor(deps, creds.apiKey).createReader(creds.merchantCode, pairingCode, name);
      const saved = await deps.serviceRpcJson<Record<string, unknown>>(env, 'save_sumup_reader_v1', {
        p_actor_user_id: access.userId,
        p_tenant_id: access.tenantId,
        p_reader_id: reader.id,
        p_reader_name: reader.name,
        p_reader_model: reader.deviceModel,
        p_enabled: creds.enabled,
        p_source: access.source,
      });
      return deps.json(statusPayload(saved));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupUnpair(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    try {
      const creds = await loadCreds(deps, env, access.tenantId);
      if (!creds) return deps.json({ error: 'SumUp ist nicht verbunden.', code: 'not_connected' }, 409, 'invalid_input', 'sumup_not_connected');
      if (creds.readerId) {
        try { await clientFor(deps, creds.apiKey).deleteReader(creds.merchantCode, creds.readerId); }
        catch (error) {
          if (!(error instanceof SumUpError) || (error.kind !== 'not_found' && error.kind !== 'conflict')) throw error;
        }
      }
      const saved = await deps.serviceRpcJson<Record<string, unknown>>(env, 'save_sumup_reader_v1', {
        p_actor_user_id: access.userId,
        p_tenant_id: access.tenantId,
        p_reader_id: '',
        p_reader_name: null,
        p_reader_model: null,
        p_enabled: creds.enabled,
        p_source: access.source,
      });
      return deps.json(statusPayload(saved));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupSetEnabled(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_MANAGER_ROLES]);
    if (access instanceof Response) return access;
    const enabled = bool(access.body, 'enabled', false);
    try {
      const creds = await loadCreds(deps, env, access.tenantId);
      if (!creds) return deps.json({ error: 'SumUp ist nicht verbunden.', code: 'not_connected' }, 409, 'invalid_input', 'sumup_not_connected');
      const saved = await deps.serviceRpcJson<Record<string, unknown>>(env, 'save_sumup_reader_v1', {
        p_actor_user_id: access.userId,
        p_tenant_id: access.tenantId,
        p_reader_id: creds.readerId ?? '',
        p_reader_name: creds.readerName,
        p_reader_model: creds.readerModel,
        p_enabled: enabled,
        p_source: access.source,
      });
      return deps.json(statusPayload(saved));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupThekeStatus(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_DESK_ROLES]);
    if (access instanceof Response) return access;
    try {
      const theke = await deps.serviceRpcJson<Record<string, unknown>>(env, 'sumup_theke_status_v1', { p_tenant_id: access.tenantId });
      return deps.json({
        readerReady: theke.readerReady === true,
        enabled: theke.enabled === true,
        connected: theke.connected === true,
        readerName: typeof theke.readerName === 'string' ? theke.readerName : null,
      });
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupCheckoutStart(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_DESK_ROLES]);
    if (access instanceof Response) return access;
    const idempotencyKey = str(access.body, 'idempotencyKey');
    const amountCents = Number(access.body.amountCents);
    const currency = (str(access.body, 'currency') || 'EUR').toUpperCase();
    if (!UUID.test(idempotencyKey) || !Number.isInteger(amountCents) || amountCents < 1 || amountCents > 100000000 || currency !== 'EUR') {
      return deps.json({ error: 'Ungültige Checkout-Angaben.', code: 'invalid_input' }, 400, 'invalid_input');
    }
    try {
      const creds = await loadCreds(deps, env, access.tenantId);
      if (!creds?.enabled || !creds.readerId || !READER_ID.test(creds.readerId)) {
        return deps.json({ error: 'Kein SumUp-Solo verbunden. Betrag manuell am Terminal eintippen.', code: 'reader_not_ready' }, 409, 'invalid_input', 'sumup_reader_not_ready');
      }
      const claimed = await deps.serviceRpcJson<CheckoutRow>(env, 'sumup_claim_checkout_v1', {
        p_tenant_id: access.tenantId,
        p_actor_user_id: access.userId,
        p_idempotency_key: idempotencyKey,
        p_amount_cents: amountCents,
        p_currency: currency,
        p_reader_id: creds.readerId,
      });
      const started = await startClaimedCheckout(deps, env, {
        tenantId: access.tenantId, idempotencyKey, amountCents, currency, creds, readerId: creds.readerId,
        returnOrigin: deps.requestOrigin(req), description: 'Theke',
      }, claimed);
      return deps.json(publicStatus(started));
    } catch (error) {
      if (error && typeof error === 'object' && 'hint' in error && (error as { hint?: string }).hint === 'idempotency_mismatch') {
        return deps.json({ error: 'Dieser Zahlungsversuch gehört zu einem anderen Betrag.', code: 'idempotency_mismatch' }, 409, 'invalid_input', 'sumup_idempotency_mismatch');
      }
      return sumupFailure(deps, error);
    }
  }

  // The Theke's checkouts run on the Solo of the business (tenant_integrations); its row is found by the key.
  const deskTarget = (tenantId: string): CheckoutTarget => ({
    tenantId,
    lookup: (env, key) => deps.serviceRpcJson<CheckoutRow | null>(env, 'sumup_checkout_by_idempotency_v1', {
      p_tenant_id: tenantId, p_idempotency_key: key,
    }),
    readerOf: creds => creds?.readerId ?? null,
    cancelReason: 'cancelled_by_desk',
  });

  async function sumupCheckoutStatus(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_DESK_ROLES]);
    if (access instanceof Response) return access;
    const idempotencyKey = str(access.body, 'idempotencyKey');
    if (!UUID.test(idempotencyKey)) {
      return deps.json({ error: 'Ungültiger Checkout.', code: 'invalid_input' }, 400, 'invalid_input');
    }
    try {
      const row = await checkoutStatusRow(deps, env, deskTarget(access.tenantId), idempotencyKey);
      if (!row) return deps.json({ error: 'Checkout nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'sumup_not_found');
      return deps.json(publicStatus(row));
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  async function sumupCheckoutCancel(req: Request, env: SumUpEnv) {
    const access = await deps.authorizeTenant(req, env, [...SUMUP_DESK_ROLES]);
    if (access instanceof Response) return access;
    const idempotencyKey = str(access.body, 'idempotencyKey');
    if (!UUID.test(idempotencyKey)) {
      return deps.json({ error: 'Ungültiger Checkout.', code: 'invalid_input' }, 400, 'invalid_input');
    }
    try {
      return await cancelCheckout(deps, env, deskTarget(access.tenantId), idempotencyKey);
    } catch (error) {
      return sumupFailure(deps, error);
    }
  }

  // Unauthenticated return_url target. Updates only a known client_transaction_id; never creates orders.
  async function sumupWebhook(req: Request, env: SumUpEnv) {
    if (req.method !== 'POST') return deps.json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
    let body: unknown;
    try { body = await req.json(); } catch { return deps.json({ error: 'invalid' }, 400, 'invalid_input'); }
    const event = parseSumUpWebhook(body);
    if (!event) return deps.json({ ok: true, ignored: true });
    try {
      const row = await deps.serviceRpcJson<CheckoutRow | null>(env, 'sumup_checkout_by_client_tx_v1', {
        p_client_transaction_id: event.clientTransactionId,
      });
      if (!row?.tenantId || !row.idempotencyKey) return deps.json({ ok: true, ignored: true });
      // Treat webhook as signal only. Failed is ignored (status poll confirms via getCheckout);
      // successful is written only after SumUp getCheckout agrees.
      if (event.status !== 'successful') return deps.json({ ok: true, ignored: true });
      const creds = await loadCreds(deps, env, row.tenantId);
      const readerId = row.readerId || creds?.readerId;
      if (!creds?.apiKey || !readerId || !row.checkoutId) {
        return deps.json({ ok: true, ignored: true });
      }
      const remote = await clientFor(deps, creds.apiKey).getCheckout(creds.merchantCode, readerId, row.checkoutId);
      if (remote.status !== 'successful') {
        return deps.json({ ok: true, ignored: true });
      }
      await deps.serviceRpcJson(env, 'sumup_set_checkout_status_v1', {
        p_tenant_id: row.tenantId,
        p_idempotency_key: row.idempotencyKey,
        p_status: 'successful',
        p_failure_reason: remote.paymentFailureReason,
      });
      return deps.json({ ok: true });
    } catch (error) {
      return deps.upstreamError('SumUp-Webhook fehlgeschlagen.', error, 500);
    }
  }

  return {
    '/api/sumup/status': sumupStatus,
    '/api/sumup/connect': sumupConnect,
    '/api/sumup/disconnect': sumupDisconnect,
    '/api/sumup/pair': sumupPair,
    '/api/sumup/unpair': sumupUnpair,
    '/api/sumup/enabled': sumupSetEnabled,
    '/api/sumup/theke-status': sumupThekeStatus,
    '/api/sumup/checkout': sumupCheckoutStart,
    '/api/sumup/checkout/status': sumupCheckoutStatus,
    '/api/sumup/checkout/cancel': sumupCheckoutCancel,
    '/api/sumup/webhook': sumupWebhook,
  } as const;
}
