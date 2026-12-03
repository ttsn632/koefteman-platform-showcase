# Order acceptance pause

A tenant can stop accepting new online orders without changing its opening hours. Migration: `supabase/migrations/202610091301_order_acceptance_pause.sql`.

## States

| Mode | Effect | End |
|---|---|---|
| `open` | Regular opening hours apply | — |
| `paused` | No new orders | `paused_until`, which must be in the future and at most 7 days ahead |
| `closed_today` | No new orders for the rest of today's service | The first regular opening of the next service day, in the tenant timezone. A service that runs past midnight belongs to the day it opened. |

The pause ends automatically at `paused_until` (exclusive), and an earlier `open` resumes it.

## Enforcement

`tenant_is_open(tenant, at)` is false while a pause is active. `create_public_order_v1` checks it before writing an order, so the public `create_public_order_secure_v1` path rejects the order with `Restaurant is currently closed`. The browser cannot bypass this check. Orders created before the pause continue as normal.

## Interface (admin UI, API, AI)

The admin UI and API or AI clients use the same RPCs over PostgREST with a signed-in member's token:

- `POST /rest/v1/rpc/set_order_acceptance_v1`, body `{p_tenant_id, p_mode, p_paused_until?, p_note?, p_source}`
  - Allowed roles: `owner`, `admin` and `staff` of an active tenant. `kitchen`, `driver`, members of a suspended tenant, non-members and anon are refused.
  - `p_source` is the declared channel: `admin_ui`, `api` or `ai`. The actor is always the token's user.
  - The call returns the new status.
- `POST /rest/v1/rpc/get_order_acceptance_status_v1`, body `{p_tenant_id}`
  - Public: anon can call it.
  - Returns `accepting_orders`, `state` (`open`, `closed`, `paused` or `closed_today`), `paused_until`, `next_opening_at`, `timezone` and `checked_at`. The internal note is not included.

## Audit

Every change writes a row to `tenant_order_acceptance_events` with:

- tenant
- actor user
- actor role
- source
- previous mode and end
- new mode and end
- note
- time

Tenant members can read this table and the current state in `tenant_order_acceptance`. Direct writes to either table are revoked, so the RPC is the only write path. Concurrent changes for one tenant are serialized, so each audit row records the state it replaced.

## Not included yet

- Holidays and exception days
- Customer-facing pause texts per tenant
- Superadmin changes via ticket

## Tests

- SQL, networkless: `supabase/tests/d3_order_pause/run.sh`
- UI logic: `node --test apps/ordering/tests/order-acceptance.test.mjs apps/admin/tests/order-acceptance.test.mjs`
