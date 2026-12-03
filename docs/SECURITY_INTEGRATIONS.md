# Tenant integrations and secret handling

## Principle

Each tenant owns its business data and its external integrations. Restaurant profile data, operational settings, API connections, Stripe, PayPal, POS/accounting adapters and similar connections must be configurable by the tenant from Admin.

Security takes priority over convenience: secrets must not be exposed to the AI assistant, browser-readable database rows, logs, analytics, support tooling, prompts, RAG documents, audit payloads or normal Admin read APIs.

## Data classes

### Normal tenant configuration
Safe to store in normal tenant-scoped tables protected by RLS:

- restaurant name and contact data
- address and legal/business display data
- opening hours
- delivery settings
- taxes and order settings
- branding and CI tokens
- feature toggles
- non-secret public IDs where appropriate

The AI assistant may read these only through permission-checked tenant tools.

### Secrets
Examples:

- Stripe secret key / restricted key
- Stripe webhook secret
- PayPal client secret
- HelloCash/Lexware/API secrets
- SMTP/API credentials
- OAuth refresh tokens
- private API keys

Secrets are entered by an authorized tenant owner/admin through a dedicated secure form. They are written through a server-side secret endpoint into a dedicated secret store/vault. The plaintext value is never written to ordinary application tables and is never returned after saving.

The normal database stores metadata only, for example provider, connection status, secret reference, last validation time and masked display hint. The secret value itself remains outside the AI-readable application data surface.

## AI boundary

The AI assistant must never receive a tool that can read or reveal secret values. It may only receive safe capabilities such as:

- `get_integration_status`
- `test_integration`
- `disconnect_integration`
- business actions that internally use a configured integration

The response to those tools may contain status/error categories and non-sensitive identifiers, but never credentials or raw provider tokens.

Even a tenant owner asking the AI to show an API key must not cause the key to be returned. Secret rotation is done through the secure Admin form.

## UI rules

Integration cards in Admin should show states such as `Nicht verbunden`, `Verbunden`, `Fehler` and `Aktion erforderlich`.

When a secret is saved, the UI immediately discards the plaintext input. Later screens show only a masked hint such as `•••• 8F3A` when technically safe, or simply `Hinterlegt`.

Sensitive credential fields use password inputs, are not prefilled and are not included in client logs or analytics events.

## Authorization

Secret creation, replacement and deletion requires an authenticated tenant member with an explicit privileged role, initially `owner` and where intended `admin`. Kitchen, driver and ordinary staff roles must not manage integrations.

Every operation validates tenant membership server-side. A tenant ID supplied by the browser is never sufficient authorization.

## Provider architecture

Stripe and PayPal checkout/payment calls happen server-side. Secret credentials never use `VITE_` environment variables and are never bundled into the storefront or Admin frontend.

For multi-tenant provider credentials, use a tenant-scoped vault/secret store plus a server-side integration adapter. Application tables contain only a secret reference and safe metadata.

This boundary also applies to the future AI/RAG subsystem: document retrieval, email analysis and AI tools cannot query the secret store directly.

## Checkout payment methods

The shop offers Stripe or PayPal only when both sources agree:

- `POST /rest/v1/rpc/get_checkout_payment_methods_v1`, body `{p_tenant_id}`
  - Public: anon can call it.
  - Returns `{cash, stripe, paypal}` as booleans, `null` for an unknown or suspended tenant. A provider is `true` only when its integration is `connected` with a bound account. No account id, status detail or configuration is returned.
- `GET /api/payment-methods?tenant=<tenantId>` on the ordering Worker
  - Returns `{stripe, paypal}` as booleans: whether this Worker has the payment mode and credentials to start that checkout for this tenant. PayPal counts with the tenant's own direct-mode credentials for the current `PAYMENT_MODE` (`docs/PAYPAL_DIREKT.md`), checked with `paypal_direct_ready_v1`, which returns a boolean and never reads the secret, otherwise with the platform partner app (`PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_PARTNER_ATTRIBUTION_ID`). No credential or account id is returned.

If either source is unknown, the shop offers no online method. Cash keeps its own rule: cash needs a customer account for pickup and delivery; guests pay online (`create_public_order_v2` refuses guest cash with `22023`, hint `cash_requires_account`, before any order is created). `create_public_order_secure_v1` refuses a Stripe or PayPal order for a tenant without that connected provider (`22023`, `payment method not available: <method>`) before any order is created.
