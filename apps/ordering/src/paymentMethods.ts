// Which payment methods the checkout offers. Stripe and PayPal need both a connected integration of the
// tenant (get_checkout_payment_methods_v1) and a Worker that can start that checkout for this tenant (/api/payment-methods).
// When either source is unknown, no online method is offered; the order RPC refuses an unconnected provider anyway.
export type PaymentMethod = 'stripe' | 'paypal' | 'cash';
export type PaymentAvailability = Record<PaymentMethod, boolean>;
export type PaymentContext = { orderType: 'pickup' | 'delivery'; signedIn: boolean };

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
type FetchLike = (input: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

// Display order; the first selectable method is the default.
export const PAYMENT_METHODS: PaymentMethod[] = ['stripe', 'paypal', 'cash'];
// Shown until the availability has loaded: cash as before, no online method.
export const CASH_ONLY: PaymentAvailability = { stripe: false, paypal: false, cash: true };

// Server message raised by create_public_order_secure_v2 for a provider the tenant has not connected.
export function isPaymentMethodUnavailableError(error: unknown) {
  const e = error as { code?: unknown; message?: unknown } | null;
  return Boolean(e && typeof e === 'object' && e.code === '22023' && typeof e.message === 'string' && e.message.startsWith('payment method not available'));
}
export const PAYMENT_METHOD_UNAVAILABLE = 'Diese Zahlungsart ist gerade nicht verfügbar. Bitte wähle eine andere.';
export const NO_PAYMENT_METHOD = 'Für diese Bestellung ist gerade keine Zahlungsart verfügbar.';

const flag = (source: unknown, method: PaymentMethod) =>
  Boolean(source && typeof source === 'object' && (source as Record<string, unknown>)[method] === true);

export async function loadPaymentAvailability(supabase: RpcClient, tenantId: string, fetchImpl: FetchLike = fetch): Promise<PaymentAvailability> {
  const [tenant, server] = await Promise.all([
    Promise.resolve(supabase.rpc('get_checkout_payment_methods_v1', { p_tenant_id: tenantId })).then(({ data, error }) => error ? null : data, () => null),
    fetchImpl(`/api/payment-methods?tenant=${encodeURIComponent(tenantId)}`).then(response => response.ok ? response.json() : null).catch(() => null),
  ]);
  return {
    stripe: flag(tenant, 'stripe') && flag(server, 'stripe'),
    paypal: flag(tenant, 'paypal') && flag(server, 'paypal'),
    // Unknown tenant data keeps cash; the order RPC stays authoritative for it.
    cash: tenant && typeof tenant === 'object' ? flag(tenant, 'cash') : true,
  };
}

// Cash is an account benefit for pickup and delivery (create_public_order_v2): the row stays visible but locked for guests.
export function cashLocked(context: PaymentContext) {
  return !context.signedIn;
}
export const CASH_REQUIRES_ACCOUNT = 'Barzahlung ist nur für registrierte Kunden mit Kundenkonto möglich.';
// Server refusal raised by create_public_order_v2 for a guest order paid in cash.
export function isCashRequiresAccountError(error: unknown) {
  const e = error as { code?: unknown; hint?: unknown } | null;
  return Boolean(e && typeof e === 'object' && e.code === '22023' && e.hint === 'cash_requires_account');
}

export function selectablePaymentMethods(availability: PaymentAvailability, context: PaymentContext) {
  return PAYMENT_METHODS.filter(method => availability[method] && (method !== 'cash' || !cashLocked(context)));
}

// The customer's choice while it is selectable, otherwise the first selectable method; null when there is none.
export function effectivePaymentMethod(chosen: PaymentMethod | null, selectable: PaymentMethod[]): PaymentMethod | null {
  return chosen && selectable.includes(chosen) ? chosen : selectable[0] ?? null;
}
