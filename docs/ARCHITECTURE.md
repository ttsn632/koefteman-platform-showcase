# Architecture

## 1. Product model

Köfteman Platform is a multi-tenant gastronomy commerce platform.

The platform has one shared domain/backend layer and multiple application surfaces:

- Admin
- Ordering
- Kitchen
- Delivery
- Custom restaurant websites

A tenant represents one restaurant/business. Tenant isolation is a core invariant.

## 2. Tenancy

All tenant-owned records must contain `tenant_id` directly or be reachable through an explicitly tenant-scoped relation.

Initial tenant:

- Köfteman

Future tenants may have completely different website designs and customer experiences. They do not use a page builder or configurable theme system.

## 3. Domain boundaries

### Products

Products, categories, options, modifiers, prices, availability, images and product metadata.

### Orders

Cart, order creation, order items, customer information, addresses, totals and order status transitions.

### Payments

Stripe, PayPal and cash are external payment mechanisms. Payment state must be represented independently from order state.

### Notifications

Email and SMS are provided through a provider abstraction. Resend is the initial email provider. SMS provider selection is deliberately isolated from business logic.

### Integrations

External systems are connected through adapters:

- HelloCash — POS/cash register
- Lexware Office — accounting
- Stripe — payment
- PayPal — payment
- Resend — email
- SMS provider — text messages

External integrations must not become hard dependencies of the core order flow. Failed synchronization should be retryable.

## 4. Applications

```text
apps/
  admin/                 Restaurant administration
  ordering/              Customer ordering flow
  kitchen/               Kitchen display / preparation workflow
  delivery/              Delivery operations
  websites/koefteman/    Custom Köfteman customer website
```

Applications consume shared packages rather than duplicating domain logic.

## 5. Shared packages

```text
packages/
  ui/                    Shared UI primitives and design system
  database/              Supabase database client and typed data access
  auth/                  Authentication and authorization helpers
  products/              Product domain
  orders/                Order domain and state machine
  payments/              Payment abstractions
  notifications/         Email/SMS abstractions
  integrations/          External provider adapters
  privacy/               Pseudonymisation before model calls
```

## 6. Infrastructure

- Supabase: PostgreSQL, Auth, Storage and Realtime
- Cloudflare Workers: frontend deployment
- Resend: transactional email
- SMS provider: order/customer text notifications

Secrets are supplied through environment variables. No API keys, tokens or credentials belong in Git.

## 7. Order lifecycle

The initial order lifecycle is:

```text
NEW
  -> CONFIRMED
  -> IN_PREPARATION
  -> READY
  -> PICKED_UP / DELIVERED
```

Cancellation and failure states will be modeled explicitly rather than encoded as arbitrary strings throughout the applications.

## 8. Development workflow

GitHub is the source of truth.

- Astra/Codex: architecture, larger changes, review and planning
- Claude Code: local CLI implementation and fast iteration
- Cursor: development environment
- Human owner: product decisions and acceptance testing

Agents should work through branches and small, reviewable commits. No agent should silently rewrite another agent's unfinished work.

## 9. Migration strategy

The existing `koefteman-app` repository is not copied wholesale into V2.

Instead:

1. Inspect the old application for required features and business rules.
2. Document the behavior that must be retained.
3. Reimplement the behavior inside the new domain architecture.
4. Remove obsolete complexity instead of preserving it for compatibility.

The old repository remains available as a reference until V2 reaches feature parity where required.
