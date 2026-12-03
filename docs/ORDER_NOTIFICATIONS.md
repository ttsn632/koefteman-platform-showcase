# Order notifications

Customer and restaurant e-mails about orders go through `public.order_notification_outbox`
and the `order-notifications` Supabase Edge Function (Resend).

## Events

| Event | When | Recipient |
|---|---|---|
| `order_placed` | cash order created | customer ("Bestellung eingegangen") |
| `order_paid` | Stripe/PayPal order goes from `pending` to `paid` | customer ("Bestellung eingegangen") |
| `order_confirmed`, `preparation_started`, `order_ready`, `delivery_started`, `delivered` | order status changes | customer |
| `payment_late_confirmed` | payment confirmed after the order was marked failed (DEV-002 DB-10) | restaurant (`restaurantEmail`) |
| `payment_on_cancelled_order` | payment confirmed for an order that is already cancelled (DEV-002 F-05) | restaurant (`restaurantEmail`) |

Each event is stored at most once per order (`unique (order_id, event)`). A late confirmation
(`failed` → `paid`) or a cancelled order does not send `order_paid`.

## Delivery and retries

1. Inserting an outbox row dispatches it to the function right away (`pg_net` trigger), to the
   URL stored in the project's Vault entry `order_notifications_function_url`. Without an
   `https://` entry the trigger sends nothing (see `docs/STAGING.md`).
2. The function claims the row with its dispatch token, renders the mail from tenant data and
   sends it with `Idempotency-Key: order-notification/<outbox id>`.
3. It records the result with `record_order_notification_result_v1`: `sent`, `skipped`
   (no customer e-mail, template disabled), `retry` (Resend 408/409/429/5xx, network, data
   unavailable) or `failed` (other 4xx, missing sender, missing order).
4. Retries back off 2, 4, 8, 16, 32 minutes. After 6 attempts the row is marked failed.
5. The sweeper (`claim_due_order_notifications_v1`, run by the ordering Worker's `scheduled`
   handler) re-dispatches due rows. It also catches rows whose first dispatch never reached
   the function, and marks a row failed after 12 dispatches that the function never claimed.

Failed and pending rows are listed in admin under **Benachrichtigungen**, where owner, admin
and staff can resend them. A resend only marks the row ("vorgemerkt"); the sweeper sends it.

Rows that were still unprocessed when the D1 migration ran are marked failed with
`legacy_unprocessed`. They are never retried automatically (the mail may be stale) and are only
sent again when staff resend them.

Each sweeper run records a heartbeat (`order_notification_sweeper_status.last_run_at`, written
only by `claim_due_order_notifications_v1`). `get_order_notification_sweeper_status_v1` reports
automatic sending as active when the sweeper ran in the last 10 minutes; admin shows this state
and does not promise a send while it is inactive.

### Enabling the sweeper (required go-live steps)

The ordering Worker's cron trigger (`"triggers": {"crons": ["*/5 * * * *"]}` in
`apps/ordering/wrangler.jsonc`, DEV-017) runs the sweeper only when `NOTIFICATION_RETRY_ENABLED=true`
is set as a secret on the ordering Worker. Until then failed mails are not retried and resent mails
stay queued. With a 5-minute cron, a retry happens at the first run after its backoff has passed.

This is independent of `RECONCILIATION_ENABLED` and `OPS_ALERTS_ENABLED`; failed and stuck mails
also raise an operator alert (`docs/BETRIEB_MONITORING.md`). The Worker calls the function with the service
role key, so the function also works with JWT verification on. Admin shows "Automatischer
Versand aktiv" once the first run has happened.

## Tenant settings

Sender name, sender address, reply-to, brand name, restaurant address for internal notices,
timezone and all customer e-mail texts are tenant data:

- `tenant_email_settings.sender_name`, `sender_email`, `reply_to_email`, `brand_name`, `primary_email`; the review
  and social links there are described under [Bewertung & Social Media](#bewertung--social-media)
- `tenants.timezone` (also used for opening hours)
- `tenant_notification_templates` (per template: subject, body, on/off, accent colour, order summary). Empty
  values use `notification_template_defaults`.

The order-received confirmations `order_placed` (cash) and `order_paid` (paid online) are mandatory
(`notification_template_defaults.is_mandatory`, UX v2 since `202611011731_customer_mail_templates.sql`): their texts
are editable, but they cannot be switched off. The set RPCs reject `enabled: false` for them, the payload always sends
them, and the snapshots mark them with `"mandatory": true`. All other customer mails, `order_confirmed` ("Bestellung
angenommen") included, have a switch and are on unless the tenant switches them off.

The sender address must be on the tenant's own verified mail domain
(`tenant_email_settings.domain_status = 'verified'` and the address domain equals `email_domain`,
case-insensitive). `set_tenant_notification_settings_v1` rejects any other `senderEmail`.
`email_domain` and `domain_status` are platform-managed; tenants cannot write them. Tenants that
existed before D1 got `koefteman.de` as their verified domain (unless one was already verified)
so they keep sending as `bestellung@koefteman.example`.

Sender resolution: `sender_email` if it is on the verified domain, otherwise
`orders_local_part@email_domain` when the domain is verified, otherwise the platform sender
`NOTIFICATION_FALLBACK_FROM` (Edge Function secret, optional). Without any of them the mail
fails visibly as `sender_not_configured`.

Placeholders in subjects and bodies: `{{customer_name}}`, `{{brand_name}}`, `{{order_number}}`,
`{{order_total}}`, `{{order_items}}`, `{{order_vat}}`, `{{ready_time}}`, `{{restaurant_phone}}`,
`{{restaurant_address}}`. Unknown placeholders are rejected. `{{order_items}}` lists the items, then the
delivery fee and one line per applied promotion or coupon (`docs/AKTIONEN_COUPONS.md`). `{{order_vat}}` lists the VAT contained per rate
(`docs/MWST_AUSWEIS.md`); the confirmations `order_placed` and `order_paid` always carry it, under the
`{{order_total}}` line when the tenant's text does not place it. `{{order_number}}` is the per-tenant
order number (`docs/ORDER_NUMBERS.md`); the default texts write it as "Nr. {{bestellnummer}}".
Customer mails render it only once an online order is paid or accepted (payload field
`customerOrderNumber`), otherwise "folgt nach Zahlung"; restaurant alerts always show the number.
`{{order_name}}` is still accepted for existing templates and renders the order number as well.
The admin editor offers the German placeholders of UX v2, which are aliases: `{{vorname}}` (first word of the
customer name), `{{name}}`, `{{bestellnummer}}`, `{{uhrzeit}}`, `{{betrieb}}`, `{{bestellung}}`, `{{summe}}`,
`{{mwst}}`, `{{telefon}}` and `{{adresse}}`. Both sets work in every text. The platform default texts use the
German names ("Hallo {{vorname}}," … "{{betrieb}}", migration `202611012301_customer_mail_german_placeholders.sql`);
texts a tenant saved keep their placeholders.

## Kunden-E-Mails (designed mails, UX v2)

Customer mails are rendered by one fixed skeleton, `supabase/functions/_shared/customer-mail.ts`, used by the
`order-notifications` function (real mails), the admin Worker (`POST /api/notifications/test-mail`) and the admin
editor (live preview), so all three show the same mail:

- Table layout with inline styles, 560 px wide and fluid on phones (Outlook gets an MSO wrapper table). Brand
  colours of v2 (paper `#fbf1dc`, ink `#121212`), square, an accent line on top of the card.
- Header: the tenant's public logo (`tenants.logo_url`, https only) on a light plate, otherwise the brand name as
  a wordmark in the accent colour. Gmail and Outlook do not show SVG, so a PNG/JPEG/GIF/WebP address is used as it
  is and an `.svg` address is replaced by the PNG rendition at the same path (Köfteman:
  `apps/ordering/public/images/logo.png`, next to `logo.svg`); any other address gets the wordmark. Köfteman's mail
  logo (`https://koefteman.de/images/logo.png`) is a fixed box at three times its display size, 660 x 120 px with the
  logo fitted and left-aligned on transparency, so the mail shows it with `width="220" height="40"` and it stays sharp
  on phones (`MAIL_LOGO`). Every other logo (another tenant's `.svg` rendition or raster address) has unknown
  proportions and keeps `height="40"` and its own width (at most 220 px); it should be at least three times that.
  An uploaded private logo (`logo_path`) also gets the wordmark. Follow-up: public mail logo rendition for uploaded
  logos. Font: Inter when installed, then system fonts. No web font is loaded (no request
  to Google from the recipient's mail client).
- Always rendered by the software: the order number ("Bestellung Nr. …", "folgt nach Zahlung" while unpaid), the
  imprint footer (brand, address, phone, e-mail) and, for the confirmations, the order summary block (items,
  delivery fee, discounts, total, VAT). Lines of the text with `{{order_items}}`, `{{order_total}}`, `{{order_vat}}`
  (or `{{bestellung}}`, `{{summe}}`, `{{mwst}}`) that hold only the placeholders, at most with a short label such as
  `Gesamt:`, become that block (placed at the first of them); any other such line stays as text with the values
  filled in, and without such lines the block follows its paragraph, otherwise it goes before the closing paragraph; a status mail shows it when its summary switch is on.
  "Geliefert" and "Abholbereit" also end with the review block (see [Bewertung & Social Media](#bewertung--social-media)).
- Dark mode: `color-scheme` meta plus `prefers-color-scheme` rules (Apple Mail, iOS, Outlook for Mac) and the
  `[data-ogsc]` rules of Outlook.com; light and dark accent variants keep the contrast.
- Every text and placeholder value is HTML-escaped; a template never carries HTML. The subject is one line.
- The plain-text part is the template text with its placeholders filled, as before.

Style values per template are fixed lists: `accent` is a key of `ACCENTS` (`rot` default, `indigo`, `kupfer`, `wald`,
`tinte`); `show_summary` switches the summary block in a status mail. Customer mails stay German; they do not use the
owner-message language layer (`packages/messages`), which is for messages to the business.

### Bewertung & Social Media

The last mail of an order, "Geliefert" (`delivered`) and "Abholbereit" (`order_ready_pickup`, "kann jetzt abgeholt
werden"; a picked-up pickup order sends no mail), closes its card with a block "Hat's geschmeckt?": a short line, a
button "Auf Google bewerten" to the Google review page and, under "Hier findest du uns", links to the Google profile,
Instagram and TikTok. No other mail shows it (`REVIEW_MAILS` in the skeleton). Brand colours (paper `#fbf1dc`, red
`#d92423`, purple `#443284`, lighter variants in dark mode), heading in Anton when installed, otherwise Impact/Arial
Black; no web font, no tracking parameters. The button is table-based with the padding on the link (Outlook on Windows
through `mso-text-raise`). The plain-text part gets the same lines with the addresses.

Each profile link shows the brand's icon above its name: the Google "G" in its four colours on white, the Instagram glyph
in white on the Instagram gradient, the TikTok note in white on black, each the brand's own mark on a rounded tile so it
shows on the light and the dark mail. They are PNG files (mail clients do not show SVG; no data URIs), 64 px for sharp
display at 32 px, with `width`/`height` and alt text, in `apps/ordering/public/images/mail/` (`google.png`,
`instagram.png`, `tiktok.png`) and served by the ordering Worker as `https://koefteman.de/images/mail/<name>.png`
(`MAIL_ICON_BASE` in the skeleton). They load only once the ordering Worker with these files is deployed; until then a
mail client shows the alt text. An icon appears only with its link.

The four addresses are tenant data in `tenant_email_settings` (migration `202611131301_customer_mail_review_links.sql`):
`google_review_url`, `google_profile_url`, `instagram_url`, `tiktok_url`, written through
`set_tenant_notification_settings_v1` with the keys `googleReviewUrl`, `googleProfileUrl`, `instagramUrl`, `tiktokUrl`
(admin: Benachrichtigungen → Absender → "Bewertung & Social Media"). Each is optional and must be an `https://` address
without spaces, quotes or angle brackets, at most 500 characters; empty removes it. An empty link is not shown, the
button needs the review address, and without any address there is no block, so the mails stay as before. They reach
the mail as `links` in the business details (`customer_mail_business_json`: editor preview and test mail) and as
`tenant.links` in `get_order_notification_payload_v1`.

Test mail ("Testmail an mich"): the admin Worker renders the editor's draft with a synthetic order and sends it with
the tenant's sender. The recipient is the login address of the caller, resolved by `begin_customer_mail_test_v1`
under the caller's own JWT; an address in the request is never used. Owners and admins of an active tenant, at
most 5 test mails per person and tenant in 10 minutes, audited (`customer_mail.test`) without the address.

## API (admin UI and AI agents use the same RPCs)

All RPCs run as the signed-in tenant user, check the role and write
`tenant_notification_audit_events` for changes. `p_channel` records the source:
`admin_ui`, `api` or `ai_agent`.

| RPC | Roles | Purpose |
|---|---|---|
| `get_tenant_notification_settings_v1(p_tenant_id)` | owner, admin | settings (sender, review/social links) and templates with defaults |
| `set_tenant_notification_settings_v1(p_tenant_id, p_settings, p_channel)` | owner, admin | partial update, validated, audited |
| `list_order_notifications_v1(p_tenant_id, p_filter, p_limit)` | owner, admin, staff | send log (`attention`, `failed`, `all`), no recipient addresses |
| `retry_order_notification_v1(p_tenant_id, p_outbox_id, p_channel)` | owner, admin, staff | resend an undelivered notification, audited |
| `get_order_notification_sweeper_status_v1(p_tenant_id)` | owner, admin, staff | whether automatic sending is active, last sweeper run |
| `get_customer_mail_templates_v1(p_tenant_id, p_channel)` | owner, admin | the eight customer mails with defaults and style values, business details for the preview |
| `set_customer_mail_template_v1(p_tenant_id, p_key, p_template, p_channel)` | owner, admin | partial update of one template (`subject`, `body`, `enabled`, `accent`, `showSummary`), validated, audited before/after |
| `begin_customer_mail_test_v1(p_tenant_id, p_template_key, p_channel)` | owner, admin | test mail: the caller's own login address and the sender data, limited and audited |

Tenant members can no longer write `tenant_email_settings` directly.

## Payment return page

After Stripe or PayPal the customer returns to `/?payment=success|pending|failed|cancelled&order=<id>`. The
ordering app reads the order state with `get_public_order_confirmation_v1(order, tenant, token)`.
The token is the DEV-002 guest checkout token. It is kept in the tab's `sessionStorage` across
the provider redirect and is never put into a URL. The RPC works for 24 hours after checkout and
returns order number, status, payment status, items, total, delivery fee, VAT breakdown and
`paymentRetryPossible` only, with no contact data. The page polls while the payment is pending and shows paid, pending, failed or
cancelled; after a PayPal decline it offers to pay again (outcomes and retry rules:
`docs/security/DEV-002-PKGC-PAYPAL-RETURN.md`). The cart is cleared only once the payment is
confirmed (`paid`), so it is still there if the payment fails.
