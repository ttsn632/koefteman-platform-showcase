// SumUp Cloud API client for Solo reader pairing and checkout (docs/SUMUP.md).
// Reference: https://developer.sumup.com/terminal-payments/cloud-api/
// * Auth: merchant API key as Bearer. Affiliate key is not auth; it is sent on every checkout.
// * Secrets (API key, affiliate key) are passed in by the caller and never logged or put on errors.
// * Solo Lite is not supported by the Cloud API; only Solo / Virtual Solo (and Go) are.
// * Checkout is asynchronous: create returns ids; final status comes from getCheckout or the return_url webhook.

export const SUMUP_API_BASE = 'https://api.sumup.com';

export type SumUpErrorKind =
  | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'validation' | 'unavailable' | 'invalid_response' | 'network';

export class SumUpError extends Error {
  override name = 'SumUpError';
  constructor(
    readonly kind: SumUpErrorKind,
    readonly status: number,
    readonly code: string,
  ) {
    super(`SumUp ${status || 'request'} ${code}`);
  }

  get temporary() {
    return this.kind === 'unavailable' || this.kind === 'network' || this.kind === 'invalid_response';
  }
}

export type SumUpReaderStatus = 'unknown' | 'processing' | 'paired' | 'expired';
export type SumUpReaderModel = 'solo' | 'virtual-solo' | string;
export type SumUpCheckoutStatus = 'pending' | 'successful' | 'failed' | 'cancelled';

export interface SumUpReader {
  id: string;
  name: string;
  status: SumUpReaderStatus;
  deviceModel: SumUpReaderModel | null;
  deviceIdentifier: string | null;
}

export interface SumUpCheckout {
  checkoutId: string | null;
  clientTransactionId: string;
  status: SumUpCheckoutStatus;
  paymentFailureReason: string | null;
}

export interface CreateCheckoutInput {
  amountCents: number;
  currency?: string;
  affiliateAppId: string;
  affiliateKey: string;
  foreignTransactionId: string;
  returnUrl?: string;
  description?: string;
}

export interface SumUpClient {
  listReaders(merchantCode: string): Promise<SumUpReader[]>;
  createReader(merchantCode: string, pairingCode: string, name: string): Promise<SumUpReader>;
  deleteReader(merchantCode: string, readerId: string): Promise<void>;
  createCheckout(merchantCode: string, readerId: string, input: CreateCheckoutInput): Promise<SumUpCheckout>;
  getCheckout(merchantCode: string, readerId: string, checkoutId: string): Promise<SumUpCheckout>;
  terminateCheckout(merchantCode: string, readerId: string): Promise<void>;
}

type FetchLike = typeof fetch;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function unwrap(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) return {};
  if (isRecord(payload.data)) return payload.data;
  return payload;
}

function unwrapList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.items)) return payload.items;
  if (isRecord(payload) && Array.isArray(payload.data)) return payload.data;
  if (isRecord(payload) && isRecord(payload.data) && Array.isArray(payload.data.items)) return payload.data.items;
  return [];
}

function mapReader(raw: unknown): SumUpReader | null {
  const row = unwrap(raw);
  const id = asString(row.id);
  const name = asString(row.name);
  if (!id || !name) return null;
  const device = isRecord(row.device) ? row.device : {};
  const status = asString(row.status) ?? 'unknown';
  return {
    id,
    name,
    status: (['unknown', 'processing', 'paired', 'expired'].includes(status) ? status : 'unknown') as SumUpReaderStatus,
    deviceModel: asString(device.model),
    deviceIdentifier: asString(device.identifier),
  };
}

function mapCheckout(raw: unknown): SumUpCheckout | null {
  const row = unwrap(raw);
  const clientTransactionId = asString(row.client_transaction_id);
  if (!clientTransactionId) return null;
  const statusRaw = asString(row.status) ?? 'pending';
  const status = (['pending', 'successful', 'failed', 'cancelled'].includes(statusRaw) ? statusRaw : 'pending') as SumUpCheckoutStatus;
  return {
    checkoutId: asString(row.checkout_id),
    clientTransactionId,
    status,
    paymentFailureReason: asString(row.payment_failure_reason) ?? asString(row.failure_reason),
  };
}

function mapError(status: number, _body: unknown): SumUpError {
  // Never copy provider titles into the error (they can echo secrets). Fixed codes only.
  if (status === 401) return new SumUpError('unauthorized', status, 'unauthorized');
  if (status === 403) return new SumUpError('forbidden', status, 'forbidden');
  if (status === 404) return new SumUpError('not_found', status, 'not_found');
  if (status === 409) return new SumUpError('conflict', status, 'conflict');
  if (status === 400 || status === 422) return new SumUpError('validation', status, 'validation');
  if (status >= 500 || status === 429) return new SumUpError('unavailable', status, 'unavailable');
  return new SumUpError('invalid_response', status, 'invalid_response');
}

export function sumupErrorMessage(error: SumUpError): string {
  if (error.kind === 'unauthorized') return 'SumUp lehnt den API-Schlüssel ab.';
  if (error.kind === 'forbidden') return 'SumUp verweigert den Zugriff (fehlende Berechtigung).';
  if (error.kind === 'not_found') return 'SumUp-Gerät oder Checkout nicht gefunden.';
  if (error.kind === 'conflict') return 'Das Solo ist gerade beschäftigt. Bitte kurz warten und erneut versuchen.';
  if (error.kind === 'validation') return 'SumUp hat die Anfrage abgelehnt. Angaben prüfen.';
  if (error.kind === 'unavailable') return 'SumUp ist vorübergehend nicht erreichbar. Bitte erneut versuchen.';
  return 'SumUp-Antwort ungültig.';
}

export function createSumUpClient(opts: { apiKey: string; fetch?: FetchLike; baseUrl?: string }): SumUpClient {
  const apiKey = opts.apiKey;
  const doFetch = opts.fetch ?? fetch;
  const base = (opts.baseUrl ?? SUMUP_API_BASE).replace(/\/+$/, '');

  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        ...init,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${apiKey}`,
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new SumUpError('network', 0, 'network');
    }
    if (res.status === 204) return null;
    const text = await res.text();
    let body: unknown = null;
    if (text) {
      try { body = JSON.parse(text); } catch { body = { title: 'invalid_json' }; }
    }
    if (!res.ok) throw mapError(res.status, body);
    return body;
  }

  return {
    async listReaders(merchantCode) {
      const body = await request(`/v0.1/merchants/${encodeURIComponent(merchantCode)}/readers`);
      return unwrapList(body).map(mapReader).filter((r): r is SumUpReader => !!r);
    },

    async createReader(merchantCode, pairingCode, name) {
      const body = await request(`/v0.1/merchants/${encodeURIComponent(merchantCode)}/readers`, {
        method: 'POST',
        body: JSON.stringify({ pairing_code: pairingCode, name }),
      });
      const reader = mapReader(body);
      if (!reader) throw new SumUpError('invalid_response', 200, 'missing_reader');
      return reader;
    },

    async deleteReader(merchantCode, readerId) {
      await request(`/v0.1/merchants/${encodeURIComponent(merchantCode)}/readers/${encodeURIComponent(readerId)}`, {
        method: 'DELETE',
      });
    },

    async createCheckout(merchantCode, readerId, input) {
      if (!Number.isInteger(input.amountCents) || input.amountCents < 1) {
        throw new SumUpError('validation', 400, 'invalid_amount');
      }
      const body = await request(
        `/v0.1/merchants/${encodeURIComponent(merchantCode)}/readers/${encodeURIComponent(readerId)}/checkout`,
        {
          method: 'POST',
          body: JSON.stringify({
            total_amount: {
              currency: input.currency ?? 'EUR',
              minor_unit: 2,
              value: input.amountCents,
            },
            affiliate: {
              app_id: input.affiliateAppId,
              key: input.affiliateKey,
              foreign_transaction_id: input.foreignTransactionId,
            },
            ...(input.returnUrl ? { return_url: input.returnUrl } : {}),
            ...(input.description ? { description: input.description } : {}),
          }),
        },
      );
      const checkout = mapCheckout(body);
      if (!checkout) throw new SumUpError('invalid_response', 200, 'missing_checkout');
      return checkout;
    },

    async getCheckout(merchantCode, readerId, checkoutId) {
      const body = await request(
        `/v0.1/merchants/${encodeURIComponent(merchantCode)}/readers/${encodeURIComponent(readerId)}/checkout/${encodeURIComponent(checkoutId)}`,
      );
      const checkout = mapCheckout(body);
      if (!checkout) throw new SumUpError('invalid_response', 200, 'missing_checkout');
      return checkout;
    },

    async terminateCheckout(merchantCode, readerId) {
      await request(
        `/v0.1/merchants/${encodeURIComponent(merchantCode)}/readers/${encodeURIComponent(readerId)}/terminate`,
        { method: 'POST', body: '{}' },
      );
    },
  };
}

/** Parse SumUp solo.transaction.updated webhook / return_url body without trusting extra fields. */
export function parseSumUpWebhook(body: unknown): {
  clientTransactionId: string;
  status: 'successful' | 'failed';
  failureReason: string | null;
} | null {
  const root = isRecord(body) ? body : null;
  if (!root) return null;
  const payload = isRecord(root.payload) ? root.payload : root;
  const clientTransactionId = asString(payload.client_transaction_id);
  const statusRaw = asString(payload.status);
  if (!clientTransactionId || (statusRaw !== 'successful' && statusRaw !== 'failed')) return null;
  return {
    clientTransactionId,
    status: statusRaw,
    failureReason: asString(payload.failure_reason),
  };
}
