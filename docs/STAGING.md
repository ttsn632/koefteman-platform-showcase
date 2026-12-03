# Staging-Umgebung (Testumgebung)

Staging ist eine vollständige zweite Umgebung, in der du neue Funktionen selbst ausprobierst, bevor sie live gehen und bevor Migrationen auf die Produktion kommen. Sie teilt **nichts** mit der Produktion:

| | Produktion | Staging |
|---|---|---|
| Ordering-Worker | `koefteman-ordering` | `koefteman-ordering-staging` |
| Admin-Worker | `koefteman-admin` | `koefteman-admin-staging` |
| Adresse | Produktiv-Domains | `test-bestellen.koefteman.example`, `test-admin.koefteman.example`, nur hinter Cloudflare Access |
| Datenbank | produktives Supabase-Projekt | eigenes, kostenloses Supabase-Projekt mit erfundenen Testdaten |
| Zahlungen | `PAYMENT_MODE` laut `wrangler.jsonc` | immer `PAYMENT_MODE=test`: Stripe-Testmodus, PayPal-Sandbox |
| E-Mails | Resend mit Produktiv-Key, Vault-Eintrag gesetzt | standardmäßig **aus** (kein Resend-Key, kein Vault-Eintrag); nur zum Testen bewusst einschaltbar mit eigenem Test-Key (Schritt 11) |

Die Konfiguration steht in `apps/ordering/wrangler.jsonc` und `apps/admin/wrangler.jsonc` unter `env.staging`. Dort gibt es keine Routen: Die Domains hängst du im Dashboard an (Schritt 6). `workers.dev` und Preview-URLs sind auch für Staging aus, damit niemand an Cloudflare Access vorbeikommt.

**Grundregeln**
- In Staging kommen **nur Test-Schlüssel** (`sk_test_…`/`rk_test_…`, PayPal-Sandbox). Ein Live-Schlüssel wird abgelehnt: Die Zahlungs-Endpunkte antworten dann mit 503.
- **Keine echten Kundendaten** in Staging, weder kopiert noch importiert. Nutze nur den Test-Tenant aus `supabase/seed/staging_test_tenant.sql` und erfundene Bestellungen.
- Staging hat standardmäßig **keinen Resend-Key** und verschickt keine E-Mails. Nur wenn du die Bestätigungs-Mails selbst testen willst, schaltest du sie nach Schritt 11 ein: mit einem eigenen, nur für Tests angelegten Resend-Key (**nie** der Produktiv-Key) und nur an Adressen, die dir gehören.
- Geheimnisse gehören nur in „Secrets“ (Cloudflare) bzw. `supabase secrets set`, **nie** in Build-Variablen, ins Repo oder in Notizen.

Du brauchst einmalig: `psql` (macOS: `brew install libpq && brew link --force libpq`), Node.js mit `npx` sowie Zugriff auf Cloudflare, Supabase, Stripe und PayPal Developer.

---

## 1. Zweites Supabase-Projekt anlegen

1. <https://supabase.com/dashboard> → **New project**. Organisation: deine, Plan: **Free**, Name: `koefteman-staging`, Region: dieselbe wie Produktion. Ein starkes Datenbank-Passwort erzeugen und im Passwort-Manager speichern.
2. Nach dem Anlegen notieren (Project Settings → **API**/**API Keys**):
   - Project URL: `https://<staging-ref>.supabase.co`
   - `anon`-Key (öffentlich)
   - `service_role`-Key (**geheim**)
3. Verbindungs-String holen: oben **Connect** → **Session pooler** (funktioniert auch ohne IPv6) → URI kopieren und das Passwort einsetzen. Im Terminal (nur für diese Sitzung, nicht speichern):
   ```sh
   export STAGING_DB_URL='postgresql://postgres.<staging-ref>:<passwort>@aws-0-<region>.pooler.supabase.com:5432/postgres'
   ```
4. Authentication → **URL Configuration**: Site URL `https://test-admin.koefteman.example`. Unter Redirect URLs `https://test-admin.koefteman.example/**` und `https://test-bestellen.koefteman.example/**` eintragen.

> Prüfe vor jedem Befehl, dass `STAGING_DB_URL` die **Staging**-Ref enthält: `echo "$STAGING_DB_URL" | grep -o 'postgres\.[a-z0-9]*'`.

## 2. Alle Migrationen in Reihenfolge einspielen

**Nur für Staging. Für die Produktion gilt das Runbook** (`docs/security/DEV-002-RELEASE-RUNBOOK.md`): Diese Schleife spielt auch die Contract-Migration mitten im Lauf ein und trägt nichts in die Migrationshistorie ein.

Im Repo-Wurzelverzeichnis auf dem Branch, den du testen willst (zum Beispiel `security/dev-002-checkout-hardening`):

```sh
for f in supabase/migrations/*.sql; do
  echo "== $f"
  psql "$STAGING_DB_URL" -X -q -v ON_ERROR_STOP=1 --single-transaction -f "$f" || { echo "ABGEBROCHEN bei $f"; break; }
done
```

Die Dateinamen beginnen mit einem Zeitstempel, deshalb läuft die Schleife in der richtigen Reihenfolge. Bei einem Fehler bricht sie ab und nennt die Datei; dank `--single-transaction` wird die abgebrochene Datei komplett zurückgerollt. Dann den Fehler klären und die Datenbank zurücksetzen (Abschnitt 10). Danach nicht einfach weitermachen.

Die Outbox-Migration `202610102101_dev016_notification_url_from_vault.sql` sorgt dafür, dass Staging **keine** E-Mail-Aufträge verschickt, solange im Vault kein Eintrag `order_notifications_function_url` steht. Vor dieser Migration hätte jede neue Datenbank ihre Aufträge an die Produktion geschickt.

Später kommen neue Migrationen dazu. Du kannst nur die neue Datei mit `psql "$STAGING_DB_URL" -X -q -v ON_ERROR_STOP=1 -f supabase/migrations/<datei>.sql` einspielen. Oder du setzt Staging zurück und spielst alles neu ein (Abschnitt 10). Der zweite Weg testet die Migrationen so, wie sie später auf die Produktion kommen.

## 3. Test-Tenant mit erfundenen Daten anlegen

```sh
psql "$STAGING_DB_URL" -X -q -v ON_ERROR_STOP=1 -f supabase/seed/staging_test_tenant.sql
```

Das legt den Tenant **„Teststube Staging“** an (Slug `staging-test`, Domain `test-bestellen.koefteman.example`), dazu:
- rund um die Uhr geöffnet,
- eine Lieferzone mit erfundenen PLZ 10115/10117/10119, 2,50 € Liefergebühr, 10 € Mindestbestellwert,
- drei Testprodukte und eine Pflicht-Optionsgruppe,
- Stripe und PayPal als „nicht verbunden“,
- keine Mail-Domain.

Das Skript lässt sich gefahrlos mehrfach ausführen. Es bricht ab, wenn die Datenbank schon einen anderen Tenant enthält, damit es nie in der Produktion landet.

Optional für Usta: Die erfundene **Testküche Musterhausen** (Sortiment mit Optionen, Kosten, teils fehlenden Allergenen und Bestellungen in jedem Status) lädt `node supabase/seed/testkueche.mjs --db-url "$STAGING_DB_URL" --staging-ref <staging-ref>` daneben (`docs/USTA_TESTKUECHE.md`).

**Deinen Admin-Zugang anlegen:** Supabase (Staging) → Authentication → Users → **Add user** → **Create new user**, deine E-Mail und ein Passwort, **Auto Confirm User** anhaken. Dann:

```sh
psql "$STAGING_DB_URL" -X -v ON_ERROR_STOP=1 -c "insert into public.tenant_users(tenant_id,user_id,role)
  select '5ea90000-0000-4000-8000-000000000001', id, 'owner' from auth.users where email = '<deine-mail>'
  on conflict do nothing"
```

Die Ausgabe muss `INSERT 0 1` lauten. Weitere Rollen wie Küche oder Fahrer legst du genauso an, mit `'kitchen'` oder `'driver'` statt `'owner'`.

## 4. Die zwei Staging-Worker anlegen

Die Worker-Namen kommen aus `env.staging` in `wrangler.jsonc`. Wähle **einen** der zwei Wege.

### Weg A: Workers Builds aus dem Branch (empfohlen)

Für jeden der beiden Worker:
1. Cloudflare → Workers & Pages → **Create** → **Import a repository** → `ttsn632/koefteman-platform`.
2. Worker-Name: `koefteman-ordering-staging` bzw. `koefteman-admin-staging`. Der Name muss exakt so lauten, sonst schlägt der Build fehl.
3. Root-Verzeichnis und Build-Befehl **wie beim produktiven Worker** übernehmen (Settings → Builds des Produktions-Workers ansehen).
4. **Deploy-Befehl:** `npx wrangler deploy --env staging`
5. **Production branch:** `security/dev-002-checkout-hardening` (oder der Branch, den du testen willst). **Builds for non-production branches: aus.**
6. Build-Variablen: siehe Schritt 5. Dort steht **kein** Geheimnis.

### Weg B: Von deinem Rechner deployen

```sh
export VITE_TENANT_SLUG=staging-test VITE_SUPABASE_URL= VITE_SUPABASE_ANON_KEY=
pnpm install
pnpm --filter @koefteman/ordering build
cd apps/ordering && npx wrangler deploy --env staging && cd ../..
pnpm --filter @koefteman/admin build
cd apps/admin && npx wrangler deploy --env staging && cd ../..
```

Die `export`-Zeile gehört in dieselbe Terminal-Sitzung wie die Builds (Grund: Schritt 5). Die leeren `VITE_SUPABASE_*`-Werte überschreiben lokale `.env`-, `.env.local`- oder `.env.production.local`-Dateien. Sonst baut Vite deren Werte ein, die Apps holen URL und Schlüssel nie von `/api/config` des Staging-Workers, und die Staging-Seite zeigt womöglich auf die **produktive** Datenbank.

> Ohne `--env staging` deployt `wrangler` in die **Produktion**. Das Deploy-Kommando immer mit `--env staging` schreiben.

## 5. Variablen und Secrets für Staging

`PAYMENT_MODE=test` kommt aus `wrangler.jsonc` und wird bei jedem Deploy gesetzt. Trage es nicht im Dashboard ein. Achtung: `wrangler deploy` löscht im Dashboard angelegte Klartext-Variablen. Secrets bleiben erhalten. Lege deshalb alles unten als **Secret** an.

Die Secrets setzt du entweder im Dashboard (Worker → Settings → Variables and Secrets → Add → Typ **Secret**) oder im Terminal. Das Terminal fragt den Wert verdeckt ab:

```sh
cd apps/ordering
for s in SUPABASE_URL SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET \
         PAYPAL_CLIENT_ID PAYPAL_CLIENT_SECRET PAYPAL_WEBHOOK_ID PAYPAL_PARTNER_ATTRIBUTION_ID; do
  npx wrangler secret put "$s" --env staging
done
cd ../admin
for s in VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY SUPABASE_SERVICE_ROLE_KEY STRIPE_SECRET_KEY \
         PAYPAL_CLIENT_ID PAYPAL_CLIENT_SECRET PAYPAL_PARTNER_ID PAYPAL_PARTNER_ATTRIBUTION_ID; do
  npx wrangler secret put "$s" --env staging
done
cd ../..
```

| Secret | Worker | Wert für Staging |
|---|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | ordering | Staging-Projekt (Schritt 1) |
| `SUPABASE_SERVICE_ROLE_KEY` | beide | Staging-`service_role`-Key, **nie** den produktiven |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | admin | Staging-Projekt (Laufzeit-Secrets trotz `VITE_`-Namen) |
| `STRIPE_SECRET_KEY` | beide | Stripe **Testmodus**: `sk_test_…` oder ein eingeschränkter `rk_test_…` |
| `STRIPE_WEBHOOK_SECRET` | ordering | `whsec_…` des **Staging**-Webhooks (Schritt 8) |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET` | beide | PayPal-**Sandbox**-App |
| `PAYPAL_WEBHOOK_ID` | ordering | ID des **Staging**-Sandbox-Webhooks (Schritt 9) |
| `PAYPAL_PARTNER_ID`, `PAYPAL_PARTNER_ATTRIBUTION_ID` | admin (BN-Code auch ordering) | Sandbox-Werte |

**Build-Variablen** (Settings → Builds → Variables). Sie sind öffentlich und landen im JavaScript:
- `koefteman-ordering-staging`: `VITE_TENANT_SLUG=staging-test`. Sonst greift `apps/ordering/.env.production` mit `koefteman`, und die Testseite findet keinen Tenant.
- `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` **nicht** als Build-Variable setzen. Dann holen beide Apps die Werte über `/api/config` (der Shop auch über `/api/storefront`) vom Staging-Worker. Kopierst du die Build-Variablen der Produktion, zeigt die Staging-Seite auf die **produktive** Datenbank.
- Nie ein Secret als Build-Variable eintragen.

Nach dem Setzen der Secrets einmal neu deployen (Weg A: Build neu starten; Weg B: Befehle aus Schritt 4).

## 6. Domains anhängen

Die Zone `koefteman.de` liegt bei Cloudflare. Für jeden Worker gilt: Worker → Settings → **Domains & Routes** → Add → **Custom domain**:
- `koefteman-ordering-staging` → `test-bestellen.koefteman.example`
- `koefteman-admin-staging` → `test-admin.koefteman.example`

Cloudflare legt DNS-Eintrag und Zertifikat selbst an. Mache erst mit Schritt 7 weiter, bevor du die Adressen jemandem gibst.

## 7. Zugriff nur für dich: Cloudflare Access

Cloudflare → **Zero Trust** → Access → Applications → **Add an application** → **Self-hosted**:

1. **Anwendung „Koefteman Staging“**
   - Destinations: `test-bestellen.koefteman.example` und `test-admin.koefteman.example`, jeweils ohne Pfad.
   - Policy: Action **Allow**, Include → **Emails** → deine E-Mail-Adresse, sonst niemand.
   - Login-Methode: One-time PIN per E-Mail reicht.
2. **Anwendung „Koefteman Staging Webhooks“** (nötig, sonst erreichen Stripe und PayPal die Webhooks nicht)
   - Destinations: `test-bestellen.koefteman.example/api/stripe/webhook` und `test-bestellen.koefteman.example/api/paypal/webhook`.
   - Policy: Action **Bypass**, Include → **Everyone**.
   - Das ist vertretbar: Beide Endpunkte nehmen nur Events mit gültiger Stripe-Signatur bzw. PayPal-Verifikation an. Gib keine weiteren Pfade frei.
3. **Anwendung „Koefteman Staging Netzdruck“** (nötig, sonst landet der Epson-Drucker auf der Access-Anmeldung; `docs/EPSON_NETZDRUCK.md`, Produktiv-Liste: `docs/CLOUDFLARE_DEPLOYMENT.md`)
   - Destination: `test-admin.koefteman.example/api/print/sdp`.
   - Policy: Action **Bypass**, Include → **Everyone**.
   - Schutz bleibt die HTTP-Digest-Anmeldung je Drucker. Gib keine weiteren Admin-Pfade frei.

Prüfen: In einem privaten Browserfenster `https://test-bestellen.koefteman.example` öffnen. Es muss die Cloudflare-Access-Anmeldung erscheinen. `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://test-bestellen.koefteman.example/api/stripe/webhook` muss `400` liefern (fehlende Signatur, also kommt der Webhook durch) und kein `302`/`403` von Access.

## 8. Stripe-Test-Webhook für Staging

Stripe Dashboard → oben **Test mode** einschalten → Developers → **Webhooks** → Add endpoint:
- **Listen to: Events on Connected accounts**
- URL: `https://test-bestellen.koefteman.example/api/stripe/webhook`
- Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
- Den **Signing secret** (`whsec_…`) als `STRIPE_WEBHOOK_SECRET` auf `koefteman-ordering-staging` setzen. Das ist ein anderer Wert als in der Produktion.

Stripe verbinden: In `test-admin.koefteman.example` unter Zahlungen „Stripe verbinden“ klicken und das Test-Onboarding durchlaufen. Stripe zeigt dabei Testdaten zum Ausfüllen an. Testkarte für Bestellungen: `4242 4242 4242 4242`, beliebiges künftiges Datum, beliebige Prüfziffer.

## 9. PayPal-Sandbox-Webhook für Staging

<https://developer.paypal.com> → **Sandbox** → Apps & Credentials → deine Sandbox-App → **Add Webhook**:
- URL: `https://test-bestellen.koefteman.example/api/paypal/webhook`
- Events: `Payment capture completed`, `Payment capture denied`, `Payment capture pending`
- Die angezeigte **Webhook ID** als `PAYPAL_WEBHOOK_ID` auf `koefteman-ordering-staging` setzen.

PayPal verbinden: In `test-admin.koefteman.example` „PayPal verbinden“ klicken und mit einem **Sandbox-Business-Konto** anmelden (developer.paypal.com → Sandbox → Accounts). Zum Bezahlen ein Sandbox-Personal-Konto nutzen.

## 10. Staging zurücksetzen

Wenn Migrationen geändert wurden, du sie von vorn testen oder die Testdaten loswerden willst: Supabase → Staging-Projekt → Project Settings → General → **Delete project**. Dann die Schritte 1 bis 3 wiederholen. In Schritt 5 nur die drei Supabase-Secrets (ordering) und die zwei `VITE_SUPABASE_*`-Secrets (admin) neu setzen und neu deployen. Stripe und PayPal musst du danach neu verbinden (Abschnitte 8 und 9).

## 11. Optional: E-Mails in Staging testen

Standardmäßig verschickt Staging keine E-Mails: Es gibt keinen Resend-Key und keinen Vault-Eintrag. Schalte E-Mails nur ein, wenn du die Bestätigungs-Mails vor dem Go-live selbst prüfen willst, und danach wieder aus.

> **Achtung:** Sobald diese Schritte ausgeführt sind, verschickt Staging **echte E-Mails** über Resend an jede Adresse, die in einer Test-Bestellung oder in den Tenant-Einstellungen steht.

1. In Resend einen **eigenen API-Key nur für Staging-Tests** anlegen (Name z. B. `koefteman-staging-test`, Berechtigung „Sending access“). **Nie** den Produktiv-Key verwenden.
2. Einschalten:
   ```sh
   supabase functions deploy order-notifications --project-ref <staging-ref> --no-verify-jwt
   supabase secrets set --project-ref <staging-ref> RESEND_API_KEY=<Staging-Test-Key aus Schritt 1>
   psql "$STAGING_DB_URL" -X -c "select vault.create_secret('https://<staging-ref>.supabase.co/functions/v1/order-notifications','order_notifications_function_url')"
   ```
3. Nur an Adressen testen, die dir gehören (oder an die Resend-Testadresse `delivered@resend.dev`), **nie** an fremde oder echte Kundenadressen. Der Test-Tenant aus dem Seed nutzt `staging-tenant@example.invalid`; diese Adresse ist absichtlich nicht zustellbar. Willst du auch die Mail an den Betrieb sehen, trage im Staging-Admin deine eigene Adresse ein.

Team-Einladungen verschickt der Admin-Worker selbst. Zum Testen auf `koefteman-admin-staging` dieselben Regeln: eigener Test-Key, nur eigene Adressen.
```sh
cd apps/admin
npx wrangler secret put RESEND_API_KEY --env staging
npx wrangler secret put INVITATION_FROM --env staging   # z. B. "Köfteman Staging <team@deine-verifizierte-domain>"
cd ../..
```
Ohne `RESEND_API_KEY` antwortet „Einladung senden“ mit 503 und legt nichts an. Abschalten mit `npx wrangler secret delete RESEND_API_KEY --env staging`.

Zum Abschalten den Vault-Eintrag löschen und den Key entfernen, danach den Key in Resend widerrufen:
```sh
psql "$STAGING_DB_URL" -X -c "delete from vault.secrets where name='order_notifications_function_url'"
supabase secrets unset --project-ref <staging-ref> RESEND_API_KEY
```

---

## Was die Produktion dazu braucht (einmalig, vor dem nächsten Produktions-Release)

1. **Vor** der Migration `202610102101_dev016_notification_url_from_vault.sql` im **produktiven** SQL-Editor ausführen:
   ```sql
   select vault.create_secret('https://<produktions-ref>.supabase.co/functions/v1/order-notifications',
                              'order_notifications_function_url');
   ```
   Fehlt der Eintrag, bricht die Migration auf einer Datenbank mit Bestellungen ab, statt die Bestell-E-Mails still abzuschalten. Die Migration bricht auch ab, wenn der Wert weder mit `https://` beginnt noch genau `disabled` lautet (z. B. Leerzeichen am Anfang oder `http://`). Prüfen: `select decrypted_secret from vault.decrypted_secrets where name='order_notifications_function_url';` liefert genau die Produktions-URL.
2. Vor dem Deploy der Worker mit `PAYMENT_MODE` prüfen, dass `STRIPE_SECRET_KEY` auf `koefteman-ordering` und `koefteman-admin` ein **Test**-Schlüssel ist (`sk_test_…`/`rk_test_…`), solange `wrangler.jsonc` `"PAYMENT_MODE": "test"` enthält. Sonst antworten alle Zahlungs-Endpunkte mit 503. Der Wechsel auf `"live"` ist ein eigener kleiner PR, erst wenn alle Live-Secrets hinterlegt sind.
3. Klartext-Variablen, die nur im Dashboard der Produktions-Worker stehen, löscht `wrangler deploy` (siehe Schritt 5). Was dort gebraucht wird, gehört als Secret oder nach `wrangler.jsonc` `vars`.
