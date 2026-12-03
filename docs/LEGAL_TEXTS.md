# Legal texts and cookie information (DEV-014)

Every shop shows Impressum, Datenschutzerklärung, AGB and Widerrufsbelehrung at `/impressum`,
`/datenschutz`, `/agb` and `/widerruf`, plus the storage information at `/cookies`. All five are
linked in the shop footer. The texts are tenant data (migration `202610151601_dev014_legal_texts.sql`).

## Sources

Each restaurant chooses one source in Admin → Rechtstexte (or through the same RPCs as an API/AI client):

| Source | How texts arrive | Kept up to date by |
|---|---|---|
| `itrk`, IT-Recht Kanzlei München | the provider pushes every new version to `POST /api/legal/itrk` on the admin Worker (Schnittstelle für Individualshops, XML) | the provider (Starter package or higher, which includes the interface) |
| `manual` | pasted in the admin | the restaurant |
| `none` | nothing; the shop shows a placeholder and the admin blocks go-live | |

Texts of every source stay stored; the shop shows the chosen source only. Switching back to `manual`
brings the pasted texts back.

The admin page shows the four texts of the chosen source with their status next to the source, picked as
radio cards; a manual text is pasted or replaced in the right-hand panel ("Einfügen"/"Bearbeiten").

### IT-Recht Kanzlei (Schnittstelle für Individualshops)

IT-Recht Kanzlei calls the interface for self-built shops the "Schnittstelle für Individualshops",
documented in the "Einbindungsanleitung für Inhouse-Individual-Shops"; it is included from the Starter
package. "LTI" (Legal Text Interface) is only the internal code name used in code comments.

1. The owner/admin clicks **Token erzeugen**. `create_legal_provider_token_v1` returns a random
   64-hex-character token once; only its SHA-256 and the last four characters are stored. A caller
   that declares `p_source = 'ai'` is refused (see `docs/SECURITY_INTEGRATIONS.md`); it can read the
   status and disconnect. `p_source` is self-declared, advisory audit metadata: the refusal stops a
   well-behaved AI client that labels itself, but it is not an enforced boundary. Any owner/admin JWT
   that sends another source (or none, default `api`) receives the token.
2. In the IT-Recht Kanzlei Mandantenportal the restaurant sets up the Schnittstelle für Individualshops
   following the Einbindungsanleitung für Inhouse-Individual-Shops, chooses the presence
   "Shop - Lieferservice (Restaurant) DE (Deutsch)" and enters the token as "API-Token" (the
   provider also calls it "individueller Zuordnungscode (API-Token)"). The endpoint is the admin Worker's `/api/legal/itrk` (shown in the admin).
   If the admin domain is behind Cloudflare Access (e.g. staging), add a separate Access application
   for the path `<admin-domain>/api/legal/itrk` with policy **Bypass**, like the `/api/health` bypass in
   `docs/BETRIEB_MONITORING.md`; the endpoint authenticates the push with the pairing token.
   The platform reports this endpoint to IT-Recht Kanzlei support once (endpoint, transfer as XML
   or form field `xml`, token authentication, no PDF storage).
3. The Mandantenportal pushes each text. The Worker checks `api_version` 1.0, the action
   (`version`/`getversion`, `getaccountlist`, `push`), the token, type, language `de` and country
   `DE`, and stores the HTML through `receive_legal_provider_text_v1` (service role). Every push is
   audited without the text (length and SHA-256). Errors use the interface's error codes (3 token, 4 type,
   6 HTML, 9/82 language, 17 country, 18 title, 50 storage, 99 other).
4. A new token replaces the old one immediately; **Trennen** revokes it. Texts already received stay.

There is no polling: the provider pushes changes, the database is the cache, and the shop reads
the current version with `get_public_legal_text_v1`. A future pull provider (an API that is asked
for texts) adds an adapter that stores through the same table and a refresh in the Worker's
`scheduled` handler.

## Security

- Provider and pasted HTML is untrusted. The shop renders it only through `sanitizeLegalHtml`
  (`apps/ordering/src/legal.ts`): structure and formatting tags, no attributes except a checked
  `href` (http, https, mailto, tel, relative), scripts/styles/embeds dropped with their content.
- The legal tables are not readable by clients. Owners and admins use the RPCs; the shop reads one
  text of an active restaurant; suspended restaurants are read-only and show no texts.
- Changes are audited in `tenant_admin_audit_events` (`legal.provider_changed`, `legal.text_saved`,
  `legal.text_removed`, `legal.text_received`, `legal.provider_token_created`, `legal.provider_token_revoked`).
  The audited `source` (`admin_ui`, `api`, `ai`) is what the caller declares, not a verified identity.
- Follow-up for the AI interface: enforce AI identity with a server-established caller identity (for
  example a JWT claim or a separate AI credential) instead of the self-declared `p_source`, so the
  provider-token refusal and the audit source hold for AI callers that do not label themselves.

## Go-live guard

`get_tenant_legal_settings_v1` returns `missing` and `goLiveReady` (a source is chosen and all four
texts exist). Until then the overview lists the legal texts as an open step of the go-live checklist
(naming the missing texts), the Rechtstexte page shows "Go-live nicht erlaubt", and each missing page in
the shop shows a placeholder. Orders are not blocked by this guard.

## Checkout

- AGB become part of the contract only if the customer is referred to them and can take note of them
  when ordering (§ 305 Abs. 2 BGB). A checkbox is not required by law, so the shop has none: directly
  above the order button it shows "Mit deiner Bestellung akzeptierst du unsere AGB. Informationen zu
  deinem Widerrufsrecht findest du in der Widerrufsbelehrung, zur Verarbeitung deiner Daten in der
  Datenschutzerklärung." with the three pages linked (opening in a new tab).
- The Widerrufsbelehrung is pre-contractual information (§ 312d BGB, Art. 246a § 1 Abs. 2 EGBGB). For
  freshly prepared food the right of withdrawal is excluded (§ 312g Abs. 2 Nr. 1 and 2 BGB), and the
  customer must be told so (Art. 246a § 1 Abs. 3 EGBGB); sealed goods such as bottled drinks can still
  be withdrawn. The text itself comes from the restaurant's provider.
- The privacy notice is only linked: processing for the order is based on the contract
  (Art. 6 Abs. 1 lit. b DSGVO) and needs no consent.
- The button that places the order keeps the wording **ZAHLUNGSPFLICHTIG BESTELLEN** (§ 312j Abs. 3
  BGB); the payment provider is not part of the label, the hint below it says when Stripe or PayPal
  follows.

## Cookie consent decision

Without an ad channel the shop sets no cookies and loads no analytics, advertising or third-party resources. It
writes only the browser-storage entries listed in `STORAGE_INVENTORY` (`apps/ordering/src/legal.ts`). Each is
strictly necessary for a service the visitor explicitly requests, so § 25 Abs. 2 Nr. 2 TDDDG (formerly TTDSG)
applies and no consent banner is needed. The shop explains these entries at `/cookies`.

The only exception are the ad channels of Werbe-Tracking (`docs/WERBE_TRACKING.md`): while a restaurant has Meta,
TikTok or Google Ads switched on with browser events, the shop shows a consent banner and loads that vendor's pixel or
Google tag (with its cookies) only after consent; `/cookies` then also lists the stored decision
(`CONSENT_STORAGE_ENTRY`), the pixels' cookies and the session entry of Google's enhanced conversions
(`MARKETING_COOKIES`, written only with consent). Only `apps/ordering/src/adPixels.ts` may load a third-party script
or touch a cookie (`apps/ordering/tests/consent.test.mjs` and `apps/ordering/tests/google-ads.test.mjs` assert no
script, cookie or `dataLayer` in the DOM before consent).

Before switching the referral program on, the owner should have counsel confirm the § 25 TDDDG classification
of `koefteman.ordering.device.v1`.

For those necessary storage entries the operator explicitly chose this information page, linked in the shop footer, over a consent banner (ad channels remain the exception above).

The checkout's address suggestions (`docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md`) keep this decision: the ordering
Worker asks Google Places on the shop's behalf, the browser loads nothing from Google and stores nothing. What the
customer types does reach Google, so the privacy notice needs the wording given in that document.

`styles.css` had a Google Fonts `@import`. It sat after other rules, so browsers ignored it and the
font never loaded; it is removed so the request cannot start working by accident. A working import
would send every visitor's IP address to Google without consent (LG München I, 20.01.2022,
3 O 17493/20). The cash label keeps using the system font, as before.

`apps/ordering/tests/legal-pages.test.mjs` drives the shop's storage writers (`shopStorage.ts`, the
payment-return link and a Supabase login) against recording storage fakes and fails when one writes a
key that is not in the inventory. `apps/ordering/tests/consent.test.mjs` checks in a DOM that no
third-party pixel script or cookie appears before consent. Adding a storage key or a tracking host
needs a consent decision (and then a consent banner that blocks the entry until the visitor agrees).
