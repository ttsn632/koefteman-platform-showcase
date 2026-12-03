// Abuse protection (docs/MISSBRAUCHSSCHUTZ.md): create_public_order_secure_v2 refuses an order over the limits of
// the restaurant with HTTP 429 and the code rate_limited; the Worker answers a too frequent checkout start the same way.

type RpcError = { code?: unknown; hint?: unknown; retryAfterSeconds?: unknown } | null | undefined;

export function isOrderRateLimitedError(error: unknown) {
  const e = error as RpcError;
  return Boolean(e && typeof e === 'object' && (e.code === 'rate_limited' || e.hint === 'rate_limited'));
}

// Neutral: names no limit, no address and no other order.
export function orderRateLimitMessage(error: unknown) {
  const wait = Number((error as RpcError)?.retryAfterSeconds);
  const when = !Number.isFinite(wait) || wait <= 0 || wait > 3600 ? 'später'
    : wait <= 90 ? 'in einer Minute' : `in etwa ${Math.ceil(wait / 60)} Minuten`;
  return `Von diesem Anschluss kamen gerade sehr viele Bestellungen. Bitte versuche es ${when} erneut.`;
}
