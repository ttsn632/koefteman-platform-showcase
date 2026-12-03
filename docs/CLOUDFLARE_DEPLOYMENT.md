# Cloudflare-Deployment (Workers)

Stand: 19.10.2026. Interne Betriebsanleitung für den Inhaber. Hier stehen keine Geheimnisse.

Köfteman ist eine einzige Multi-Tenant-Plattform. Ein neuer Mandant bekommt **keinen** eigenen Worker.
Alles läuft auf **Cloudflare Workers** mit statischen Assets (kein Cloudflare Pages, kein Netlify mehr).

## Überblick

| Worker | Config | Domains | Zweck |
|---|---|---|---|
| `koefteman-ordering` | `apps/ordering/wrangler.jsonc` | `koefteman.de`, `bestellen.koefteman.de` (Redirect, siehe unten) | Shop, `/api/*` inkl. Stripe- und PayPal-Webhooks, Cron |
| `koefteman-admin` | `apps/admin/wrangler.jsonc` | `admin.koefteman.example` hinter Cloudflare Access; `kueche.koefteman.example` ohne Access, nur Übersicht, Bestellungen, Theke und Küche (`docs/KUECHE_SUBDOMAIN.md`) | Restaurant-Admin, Küche, Fahrer, Kasse (`docs/KASSE.md`), Cron der Integrations-Outbox (HelloCash, `docs/HELLOCASH.md`; Belege, `docs/BELEGE.md`; Server-Kaufereignisse der Werbe-Kanäle nur mit Secret `ADS_EVENTS_ENABLED=true`, `docs/WERBE_TRACKING.md`), Eingang „Belege per E-Mail“ (`email()`-Handler) |
| `koefteman-landing` | `apps/landing/wrangler.jsonc` | keine | alte Holding-Page, nur noch als Rollback-Ziel |

Staging (`koefteman-ordering-staging`, `koefteman-admin-staging`) ist in `docs/STAGING.md` beschrieben.
Für Releases mit Datenbank-Migrationen gilt zusätzlich das Release-Runbook: `docs/security/DEV-002-RELEASE-RUNBOOK.md`.

## Workers Builds

`koefteman-ordering` und `koefteman-admin` sind per Workers Builds mit `ttsn632/koefteman-platform` verbunden
(Worker → Settings → Builds). Root-Verzeichnis ist das Repository-Root.

- **Production branch:** `admin-preview`
- **Build-Befehl** (alle Branches):
  ```
  pnpm install --no-frozen-lockfile && pnpm --filter @koefteman/<app> build
  ```
- **Deploy-Befehl, Production branch:**
  ```
  npx wrangler deploy --config apps/<app>/wrangler.jsonc --env=""
  ```
- **Deploy-Befehl, Non-production branches:** `npx wrangler versions upload` (lädt nur eine Version hoch, geht nicht live).

`<app>` ist `ordering` bzw. `admin`. `--env=""` wählt ausdrücklich die Top-Level-Umgebung (Produktion) und nicht `env.staging`.

**Warum das wichtig ist:** Bis Oktober 2026 stand auch beim Production branch `wrangler versions upload`.
Merges wurden gebaut, gingen aber nie live. Wer danach ein Secret änderte, löste ein Deployment der damals aktiven,
also alten Version aus. Steht beim Production branch wieder `versions upload`, ist genau dieser Fehler zurück.

## Wie ein Merge live geht

1. PR wird nach `admin-preview` gemergt.
2. Workers Builds startet für beide Worker einen Build (Dashboard → Worker → Deployments bzw. Builds).
3. Der Deploy-Schritt `wrangler deploy` erstellt eine neue Version und schaltet sie sofort auf 100 % live.
4. Schlägt der Build fehl, bleibt die bisherige Version aktiv. Der Fehler steht im Build-Log.

Ändert ein Merge Datenbank-Migrationen, gilt die Reihenfolge aus dem Release-Runbook. Migrationen laufen nie automatisch mit.

## Aktives Deployment prüfen

- Dashboard → Workers & Pages → Worker → **Deployments**: Die oberste Zeile ist aktiv (100 %). Die Version zeigt den Commit-Hash
  aus dem Build. Er muss zum letzten Merge-Commit auf `admin-preview` passen (`git log origin/admin-preview -1`).
- CLI (mit Cloudflare-Login):
  ```
  npx wrangler deployments list --config apps/ordering/wrangler.jsonc --env=""
  npx wrangler deployments list --config apps/admin/wrangler.jsonc --env=""
  ```
- Im Browser `https://koefteman.de` bzw. `https://admin.koefteman.example` neu laden (ggf. ohne Cache) und die neue Änderung prüfen.

## Rollback

**Code-Rollback:** Worker → Deployments → frühere Version → **Rollback**. Das wirkt sofort und baut nichts neu.
Der nächste Merge auf `admin-preview` deployt wieder den neuesten Stand. Bei Releases mit Migrationen vorher
das Release-Runbook lesen: Der Admin ist nach bestimmten Migrationen nicht auf alte Versionen rückrollbar.

CLI-Alternative: `npx wrangler rollback --config apps/<app>/wrangler.jsonc --env=""`.

**Notfall, Shop komplett vom Netz:** `koefteman.de` wieder an `koefteman-landing` hängen:

1. `koefteman-ordering` → Settings → Domains & Routes → Custom domain `koefteman.de` entfernen.
2. `koefteman-landing` → Settings → Domains & Routes → Add → Custom domain `koefteman.de`.

Solange das gilt, kommen auch keine Stripe-/PayPal-Webhooks an (`https://koefteman.de/api/...`). Die Anbieter wiederholen
Webhooks eine Zeit lang. Danach in umgekehrter Reihenfolge zurückstellen.

`koefteman-landing` hat keinen Build. Bei Bedarf manuell deployen: `pnpm --filter @koefteman/landing deploy`.

## Domains und Weiterleitungen

Die Zone `koefteman.de` liegt bei Cloudflare. Custom Domains hängen im Dashboard am Worker; `wrangler.jsonc` enthält keine Routen,
`workers_dev` und `preview_urls` sind aus. Welche Domain des Admin-Workers nur die Küche zeigt, steht in der Var `KITCHEN_HOSTS`
(`apps/admin/wrangler.jsonc`).

| Adresse | Ziel |
|---|---|
| `koefteman.de` | Custom Domain von `koefteman-ordering` |
| `bestellen.koefteman.de` | Custom Domain von `koefteman-ordering`. Redirect Rule: 301 auf `https://koefteman.de` (Pfad bleibt), **außer** `/api/*` |
| `www.koefteman.de` | Redirect Rule: 301 auf `https://koefteman.de` |
| `admin.koefteman.example` | Custom Domain von `koefteman-admin`, hinter Cloudflare Access |
| `kueche.koefteman.example` | Custom Domain von `koefteman-admin`, **ohne** Cloudflare Access: nur Übersicht, Bestellungen, Theke und Küche mit App-Login (`docs/KUECHE_SUBDOMAIN.md`) |

`/api/` ist vom Redirect ausgenommen, damit ältere Webhook- und API-Aufrufe auf `bestellen.koefteman.de` weiter funktionieren.

## Cloudflare Access (Zero Trust)

- Application für `admin.koefteman.example`, Policy **„Nur Inhaber“**: E-Mail des Inhabers sowie `kueche@koefteman.example`, `fahrer@koefteman.example` und `kasse@koefteman.example` (Kassen-Tablet, `docs/KASSE.md`).
- Login-Methoden: Cloudflare-Login und **One-time PIN** (Code per E-Mail).
- Bypass-Application **„bestellen Webhooks“** für `/api/stripe/webhook`, damit Stripe ohne Access-Login durchkommt.
  Wird eine Access-Application auf eine Shop-Domain erweitert, muss diese Ausnahme mitwandern.
- Bypass nur für den PassPRNT-Download-Pfad `admin.koefteman.example/api/hellocash/receipts/print-file` (Star PassPRNT holt den HTML-Bon ohne Browser-Session). Schutz über das kurzlebige signierte HMAC-Token im Query-Parameter `t` (siehe `docs/HELLOCASH.md`, `docs/THEKE.md`).
- Für `kueche.koefteman.example` gibt es **keine** Access-Application (Küchen-Tablet mit App-Login, `docs/KUECHE_SUBDOMAIN.md`). Die Application für `admin.koefteman.example` wird dafür nicht geändert.
- Bypass nur für den Netzdruck-Pfad `admin.koefteman.example/api/print/sdp` (und auf Staging `test-admin.koefteman.example/api/print/sdp`): Epson-Drucker mit Server Direct Print holen dort ihre Druckaufträge ohne Browser-Session. Schutz über die HTTP-Digest-Anmeldung je Drucker und das Rate-Limit `print_poll` (siehe `docs/EPSON_NETZDRUCK.md`).

## Email Routing

Cloudflare Email Routing leitet `kueche@koefteman.example`, `fahrer@koefteman.example` und `kasse@koefteman.example` an das Postfach des Inhabers weiter.
So kommen die One-time-PINs für Küche, Fahrer und Kasse beim Inhaber an.

Die Eingangsadressen für Belege („Belege per E-Mail“) gehen per Email Routing an den Worker `koefteman-admin`: eine eigene
Domain mit Catch-all-Regel oder die Subdomain `belege.koefteman.example` mit einer Regel je Adresse. Einrichtung und Test stehen in
`docs/BELEGE.md`, Abschnitt „Einrichtung durch die Plattform“. Ohne das Secret `DOCUMENT_INBOUND_DOMAIN` ist der Eingang aus.

## Externe Endpunkte

- Stripe-Webhook: `https://koefteman.de/api/stripe/webhook`
- PayPal-Webhook (pro Restaurant-App): `https://koefteman.de/api/paypal/webhook` (siehe `docs/PAYPAL_DIREKT.md`)
- Supabase → Authentication → URL Configuration → **Site URL:** `https://koefteman.de`

Wechselt die Shop-Domain, müssen diese drei Stellen mit angepasst werden, dazu `tenants.domain` und die Google-/Apple-Anmeldung (`docs/SOCIAL_LOGIN.md`, Abschnitt 10).

## Variablen und Secrets

- **Vars** (öffentlich) stehen in `wrangler.jsonc`, z. B. `PAYMENT_MODE`. Änderungen nur per PR.
- **Secrets** (Worker → Settings → Variables and Secrets bzw. `npx wrangler secret put <NAME> --config apps/<app>/wrangler.jsonc --env=""`):
  Zahlungs-Keys, Supabase-Service-Role-Key usw. Nie ins Repo, nie als Build-Variable. Auch Schalter wie
  `AUTH_OAUTH_PROVIDERS` (Google-/Apple-Anmeldung, `docs/SOCIAL_LOGIN.md`) stehen hier, damit ein Deploy sie nicht löscht.
  Optional `GOOGLE_MAPS_API_KEY` auf dem Ordering-Worker schaltet die Adressvorschläge an der Kasse ein (`docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md`).
  Optional `USTA_PUSH_VAPID_PUBLIC_KEY`, `USTA_PUSH_VAPID_PRIVATE_KEY` und `USTA_PUSH_VAPID_SUBJECT` auf dem Admin-Worker schalten die Push-Mitteilungen der Inhaber-App „Usta“ ein (`docs/USTA_APP.md`).
  Optional `USTA_MAIL_FORWARD` auf dem Admin-Worker (`<domain>=<bestätigtes Postfach>`, mehrere durch Komma): Mails an die Postfächer des Betriebs, die per Email Routing beim Worker ankommen, gehen unverändert dorthin und als Kopie an Usta (`docs/USTA_MAIL.md`). Ohne das Secret weist der Worker solche Mails ab; deshalb erst setzen, dann das Routing umstellen.
- **Build-Variablen** (Settings → Builds → Variables) landen im JavaScript und sind öffentlich. Dort steht kein Geheimnis.

**Achtung:** Ein Secret anlegen, ändern oder löschen erstellt sofort ein neues Deployment der **aktuell aktiven** Version mit
den neuen Secrets. Es baut keinen Code neu. Vorher unter Deployments prüfen, dass die aktive Version die gewünschte ist.

## Mandanten-Routing

Die Mandantenauswahl liegt in der Anwendung bzw. in Supabase. Spätere Hostnamen wie `restaurant-a.koefteman.de` oder eigene
Kundendomains zeigen alle auf denselben Ordering-Worker; die App ordnet den Hostnamen der passenden Zeile in `tenants` zu.

## Nutzungsmessung

`supabase/migrations/202609140001_tenant_usage_metering.sql` legt ein Append-only-Nutzungsjournal an.
Kennzahlen: `orders_created`, `orders_completed`, `orders_cancelled` und abgeschlossener Umsatz (`amount_cents` bei `orders_completed`).
Tagesübersicht: View `tenant_usage_daily`. Lesen dürfen per RLS nur Owner und Admins des Mandanten; Browser-Clients können keine Ereignisse schreiben.

## Preisprinzip

Rohe Cloudflare- oder Supabase-Abrechnungseinheiten werden Restaurants nicht direkt gezeigt. Das interne Journal bleibt detailliert,
daraus wird ein einfaches Preismodell abgeleitet (z. B. Grundgebühr + abgeschlossene Bestellungen).
