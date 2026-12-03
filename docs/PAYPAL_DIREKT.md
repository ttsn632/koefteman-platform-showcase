# PayPal direkt mit dem eigenen Geschäftskonto

Jedes Restaurant kann PayPal mit seinem **eigenen PayPal-Geschäftskonto** anbieten. Es trägt im Admin die Zugangsdaten seiner eigenen PayPal-App ein, und jede PayPal-Zahlung im Shop geht direkt auf sein Konto. Die Plattform braucht dafür keine eigenen PayPal-Zugangsdaten und keine Freischaltung im PayPal-Partnerprogramm. Das Partnerprogramm (Händler-Anmeldung über die Plattform) bleibt im Code und ist für später gedacht.

## Was das Restaurant braucht

- Ein PayPal-Geschäftskonto (PayPal Business), das Zahlungen empfangen kann.
- Eine Rolle **Inhaber** oder **Admin** im Restaurant-Admin.

## Einrichten (Admin → Integrationen → PayPal)

Der Admin zeigt oben, welche Umgebung gilt: **Live** (echte Zahlungen) oder **Sandbox** (Testmodus). Das folgt `PAYMENT_MODE` der Worker (`apps/*/wrangler.jsonc`). Die App muss zur angezeigten Umgebung passen.

1. Auf [developer.paypal.com](https://developer.paypal.com/dashboard/applications) mit dem PayPal-Geschäftskonto anmelden, oben auf **Live** (bzw. Sandbox) umschalten.
2. **Apps & Credentials** → **Create App** → Name z. B. `Shop`, Typ **Merchant** → Create App.
3. **Client ID** und **Secret** der App kopieren.
4. In derselben App unter **Webhooks** → **Add Webhook**:
   - Webhook URL: `https://<Shop-Adresse>/api/paypal/webhook` (der Admin zeigt die Adresse des Shops an, z. B. `https://bestellen.koefteman.de/api/paypal/webhook`).
   - Ereignisse: **Payment capture completed**, **Payment capture denied**, **Payment capture pending** (`PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.PENDING`).
   - Speichern und die angezeigte **Webhook ID** kopieren.
5. Im Admin Client-ID, Secret und Webhook-ID eintragen → **Prüfen und speichern**.

Beim Prüfen fragt der Admin-Worker PayPal, ohne etwas anzulegen oder Geld zu bewegen:
- ob PayPal Client-ID und Secret in dieser Umgebung annimmt (Token-Anfrage),
- ob der Webhook zu dieser App gehört, auf `/api/paypal/webhook` zeigt und die drei Ereignisse sendet (`GET /v1/notifications/webhooks/{id}` mit diesem Token).

Nur wenn beides klappt, wird gespeichert. Die Client-ID ist das verbundene Konto des Restaurants: Eine PayPal-App kann nur mit einem Restaurant verbunden sein. Eine Händler-ID muss niemand eintragen. Der Shop legt jede Bestellung mit der App des Restaurants an und zieht sie damit ein, also geht das Geld immer auf das Konto, dem die App gehört.

Danach steht dort „Verbunden“, und der Shop bietet PayPal an. Das Secret wird nie wieder angezeigt; zum Ersetzen einfach neue Zugangsdaten eintragen und speichern. **PayPal trennen** löscht das Secret und die Verbindung, der Shop bietet PayPal dann nicht mehr an.

Typische Meldungen:
- „PayPal lehnt Client-ID oder Secret ab“: falsch kopiert, oder die App gehört zur anderen Umgebung (Sandbox statt Live).
- „Bitte Client-ID, Secret und Webhook-ID vollständig aus der PayPal-App kopieren“: ein Feld fehlt oder ist unvollständig.
- „Diese Webhook-ID gibt es in dieser PayPal-App nicht“: ID eines anderen Webhooks oder einer anderen App.
- „Die Webhook-URL muss auf /api/paypal/webhook deines Shops zeigen“ bzw. „Dem Webhook fehlen Ereignisse“: Webhook in PayPal bearbeiten.
- „Diese PayPal-App ist bereits mit einem anderen Betrieb verbunden“: Jedes Restaurant braucht seine eigene App.

## Für API und KI

Dieselben Endpunkte des Admin-Workers wie die Oberfläche, mit dem Supabase-Token eines Inhabers oder Admins (`Authorization: Bearer <JWT>`) und `source` `admin_ui`, `api` oder `ai`:

- `POST /api/paypal/status` `{tenantId}`: `{mode:'direct', status, connected, environment, credentialsEnvironment, environmentMatches, clientId, webhookId, verifiedAt}`. Nie das Secret.
- `POST /api/paypal/direct` `{tenantId, clientId, clientSecret, webhookId}`: prüft Token und Webhook bei PayPal und speichert nur, wenn beides klappt.
- `POST /api/paypal/disconnect` `{tenantId}`: trennt PayPal.

Eine KI soll das Secret nicht selbst eintragen: Es gehört in das Admin-Formular (`docs/SECURITY_INTEGRATIONS.md`, KI-Grenze). Status und Trennen sind für sie unbedenklich.

## Sicherheit

- Das Secret liegt nur in Supabase Vault. `tenant_integration_secrets` hält die Referenz und ist für `anon` und `authenticated` gesperrt; auch Inhaber lesen es nicht. Nur der Ordering-Worker liest es mit der Service-Rolle über `paypal_direct_credentials_v1`. Bestellung, Rückkehr von PayPal, Webhook und Abgleich brauchen es; die Prüfung, ob der Shop PayPal anbietet (`/api/payment-methods`), fragt nur `paypal_direct_ready_v1` (ja/nein für die Umgebung, liest kein Secret).
- Speichern und Trennen laufen über `save_paypal_direct_credentials_v1` und `clear_paypal_direct_credentials_v1` (nur Service-Rolle); die Datenbank prüft die Rolle Inhaber/Admin erneut und schreibt `tenant_admin_audit_events` (`integration.credentials_saved`, `integration.credentials_cleared`, `integration.account_bound`), ohne das Secret.
- Der Ordering-Worker nimmt für ein Restaurant im Direktmodus dessen App für Bestellung, Capture, Webhook-Prüfung (mit dessen Webhook-ID) und Abgleich. Jeder Checkout ist an die App (Client-ID als Konto des Checkouts) und an seine gespeicherte PayPal-Bestell-ID gebunden; gehört ein Checkout zu einer früheren App des Restaurants, wird er nicht eingezogen bzw. das Webhook-Ereignis ignoriert (`account_mismatch`). Den Zahlungsempfänger (`merchant_id`), den PayPal zur Bestellung meldet, schreibt der Worker nur ins Log (`paypal_direct_payee` mit `attemptId` und PayPal-Bestell-ID `reference`, damit jede Zeile einer Bestellung zugeordnet werden kann), er wird nicht verglichen. Betrag, Währung und Idempotenz werden wie im Partnermodus geprüft; im Partnermodus bleibt auch die Prüfung des Zahlungsempfängers. Zugangsdaten der anderen Umgebung gelten nicht; dann bietet der Shop PayPal nicht an.
- Migration: `supabase/migrations/202610191001_paypal_direct_credentials.sql`. Tests: `supabase/tests/paypal_direct/run.sh`, `apps/ordering/tests/paypal-direct.test.mjs`, `apps/admin/tests/paypal-direct.test.mjs`.
