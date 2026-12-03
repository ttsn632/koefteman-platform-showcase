# Schutz vor Missbrauch (Fake-Bestellungen, Anmeldung, Einladungen)

Der Shop ist öffentlich. Ohne Bremse könnte jemand anonym in kurzer Zeit Hunderte Bestellungen anlegen: Barbestellungen, die die Küche zubereitet, oder unbezahlte Online-Bestellungen, mit denen man Bestellnummern ausprobiert. Diese Änderung bremst solche Serien auf dem Server, ohne normale Stammkunden zu behindern, und räumt unbezahlte Online-Bestellungen automatisch auf.

Migration: `supabase/migrations/202610191701_abuse_protection.sql`. Tests: `supabase/tests/abuse_protection/run.sh` (SQL und Ende-zu-Ende über PostgREST), `apps/ordering/tests/abuse-protection.test.mjs`, `apps/admin/tests/abuse-protection.test.mjs`, `packages/database/tests/auth-errors.test.mjs`.

## Was gebremst wird

| Vorgang | Wo die Bremse sitzt | Zählt pro | Standard | Einstellbar durch |
|---|---|---|---|---|
| Bestellung anlegen (`create_public_order_secure_v1`) | in der Datenbank-Funktion selbst | Anschluss (IP-Adresse) je Restaurant | 15 in 10 Min., 60 in 24 Std. | Inhaber und Admins des Restaurants |
| Preis des Warenkorbs abfragen (`quote_cart_v1`, `docs/PREISBERECHNUNG.md`), Vorschläge holen und annehmen (`get_upsell_suggestion_v1`, `accept_upsell_suggestion_v1`, `docs/UPSELLING.md`), ein gemeinsamer Zähler | in der Datenbank-Funktion selbst | Anschluss je Restaurant | 300 in 10 Min., 3000 in 24 Std. | Plattformbetreiber (SQL) |
| Zahlung starten (`/api/stripe/checkout`, `/api/paypal/checkout`) | Ordering-Worker | Anschluss, plattformweit | 30 in 10 Min. | Plattformbetreiber (SQL) |
| Adressvorschläge an der Kasse (`/api/address/autocomplete`, `/api/address/details`, `docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md`) | Ordering-Worker | Anschluss, plattformweit | 120 in 10 Min., 600 in 24 Std. | Plattformbetreiber (SQL) |
| SMS-Code für die Handynummer (`/api/phone/send-code`, `docs/HANDYNUMMER_BESTAETIGUNG.md`) | Datenbank-Funktion `start_phone_verification_v1`, vom Ordering-Worker gerufen | Handynummer, Kundenkonto, Anschluss und einmal plattformweit | je Nummer und Konto 3 in 15 Min. und 5 in 24 Std., je Anschluss 6 in 15 Min. und 20 in 24 Std., plattformweit 500 in 24 Std. | Plattformbetreiber (SQL) |
| Newsletter-Anmeldung (`/api/newsletter/subscribe`, `docs/KUNDEN_NEWSLETTER.md`) | Datenbank-Funktion `request_newsletter_subscription_v1`, vom Ordering-Worker gerufen | E-Mail-Adresse und Anschluss, plattformweit | je Adresse 3 in 1 Std. und 5 in 24 Std., je Anschluss 10 in 10 Min. und 30 in 24 Std. | Plattformbetreiber (SQL) |
| Entscheidung im Cookie-Banner (`/api/consent`, `docs/WERBE_TRACKING.md`) | Datenbank-Funktion `record_tracking_consent_v1`, vom Ordering-Worker gerufen | Anschluss, plattformweit | 30 in 10 Min., 200 in 24 Std. | Plattformbetreiber (SQL) |
| Einladung ansehen (`/api/invitations/preview`) | Admin-Worker | Anschluss, plattformweit | 30 in 10 Min. | Plattformbetreiber (SQL) |
| Einladung annehmen (`/api/invitations/accept`) | Admin-Worker | Anschluss, plattformweit | 10 in 10 Min. | Plattformbetreiber (SQL) |
| Netzdruck-Abruf der Epson-Drucker (`/api/print/sdp`, `docs/EPSON_NETZDRUCK.md`) | Admin-Worker, vor der Anmeldung des Druckers | Anschluss, plattformweit | 1200 in 10 Min. | Plattformbetreiber (SQL) |
| Anmeldung der Küche auf `kueche.koefteman.example` (`/api/kitchen/login`, `docs/KUECHE_SUBDOMAIN.md`) | Datenbank-Funktion `consume_kitchen_login_limit_v1`, vom Admin-Worker vor der Passwortprüfung gerufen; bei Ausfall keine Anmeldung | E-Mail-Adresse und Anschluss, plattformweit | je Adresse 5 in 15 Min. und 30 in 24 Std., je Anschluss 10 in 15 Min. und 50 in 24 Std. | Plattformbetreiber (SQL) |
| SumUp Solo an der Theke auf `kueche.koefteman.example` (`/api/sumup/checkout` als `kitchen_sumup_start`; `/api/sumup/theke-status`, `/api/sumup/checkout/status`, `/api/sumup/checkout/cancel` als `kitchen_sumup_poll`; `docs/KUECHE_SUBDOMAIN.md`) | Admin-Worker, vor der Prüfung der Küchen-Sitzung; nur auf dem Küchen-Host | Anschluss, plattformweit | Start 60 in 10 Min., Status und Abbruch 1200 in 10 Min. | Plattformbetreiber (SQL) |
| Anmelden, Registrieren, „Passwort vergessen?“ | Supabase Auth | Anschluss (bei Mails zusätzlich E-Mail-Adresse) | Supabase-Standard, siehe unten | Plattformbetreiber (Supabase-Dashboard) |

„Anschluss“ heißt: die IPv4-Adresse, bei IPv6 das ganze /64-Netz (ein Haushalt bekommt meist ein ganzes /64). Eine Geräte-Kennung aus dem Browser wird bewusst nicht verwendet: Der Browser kann sie beliebig wechseln, sie bremst also nur ehrliche Kunden. Auch die E-Mail-Adresse der Bestellung wird bewusst nicht gezählt: Wer angreift, wechselt sie beliebig, und wer die Adresse eines Kunden kennt, könnte diesen Kunden sonst mit ein paar Bestellungen für einen Tag aussperren.

Die Standardwerte lassen einem Haushalt, einem Büro mit mehreren Bestellern oder vielen Kunden hinter einem Mobilfunk-Anschluss genug Luft. Wer gebremst wird, kann es nach Ablauf des Zeitraums erneut versuchen.

## So funktioniert die Bremse

- **Eine Bremse für alle Wege, in Postgres.** Der Browser ruft `create_public_order_secure_v2` (alte Clients `v1`) direkt über die Supabase-API auf. Deshalb zählt die Funktion selbst, bevor sie irgendetwas prüft oder anlegt. Niemand kann daran vorbei, auch nicht mit eigenem Code und dem öffentlichen `anon`-Key. Die Worker (Zahlung starten, Einladungen) fragen dieselbe Bremse über `consume_rate_limit_v1` (nur Service-Role).
- **Feste Zeitfenster.** Jede Regel ist „höchstens N in Zeitraum T“. Mehrere Regeln pro Vorgang sind möglich (z. B. 10 Min. und 24 Std.); eine einzige überschrittene Regel reicht für die Ablehnung.
- **Woher die IP-Adresse kommt.** Vor der Supabase-API und vor unseren Workern steht Cloudflare. Cloudflare setzt den Header `cf-connecting-ip` selbst und überschreibt, was der Browser mitschickt. Nur dieser Header zählt. `x-forwarded-for` wird nicht benutzt, weil ein Client dort vorne beliebige Werte einsetzen kann (der Ende-zu-Ende-Test E-02 prüft das).
- **Nur API-Anfragen.** Gezählt wird nur, was über die Supabase-API kommt (PostgREST setzt dann `request.headers`). Direkte Datenbank-Sitzungen (SQL-Editor, Migrationen, Tests) werden nicht gezählt.
- **Lieber durchlassen als aussperren.** Fehlt die IP-Adresse (z. B. lokale Entwicklung) oder ist die Bremse selbst nicht erreichbar, läuft die Anfrage weiter. Ein Ausfall der Bremse sperrt also nie Kunden aus; die Worker schreiben dann eine Log-Zeile `rate_limit_unavailable`.
- **Abgelehnte Bestellungen legen nichts an.** Die Funktion antwortet mit HTTP **429**, dem Header `Retry-After` (Sekunden) und dem Inhalt `{"code":"rate_limited","hint":"rate_limited","retryAfterSeconds":…}`. Es entsteht keine Bestellung. Die Funktion bricht dabei nicht mit einem Fehler ab, sondern gibt zurück; so bleibt der Zähler und die Statistik der Ablehnung gespeichert.

## Was Kunden und Mitarbeitende sehen

Alle Texte sind deutsch und neutral. Sie nennen keine Grenze, keine anderen Bestellungen und verraten nicht, ob es zu einer E-Mail-Adresse ein Konto gibt.

| Stelle | Text |
|---|---|
| Kasse, Bestellung abgelehnt | „Von diesem Anschluss kamen gerade sehr viele Bestellungen. Bitte versuche es in etwa N Minuten erneut.“ (bzw. „in einer Minute“ oder „später“) |
| Kasse, Gutscheincode nach zu vielen unbekannten Codes (`coupon_attempt`: 20 in 10 Min., 100 in 24 Std. je Anschluss; nur Angebote und Bestellungen mit Code, `docs/AKTIONEN_COUPONS.md`) | wie „Bestellung abgelehnt“ (HTTP 429 `rate_limited`) |
| Kasse, Zahlung starten abgelehnt | „Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.“ |
| Einladungsseite | „Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und lade die Seite dann neu.“ bzw. derselbe Text wie oben beim Annehmen |
| Anmeldung (Shop und Admin) und Registrierung (Shop), wenn Supabase bremst | „Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.“ |
| Anmeldung der Küche (`kueche.koefteman.example`), gesperrt | „Zu viele Anmeldeversuche. Die Anmeldung ist für N Minuten gesperrt.“ |
| Anmeldung im Shop mit falschem Passwort | „E-Mail-Adresse oder Passwort ist falsch.“ |
| „Passwort vergessen?“ | unverändert immer dieselbe Bestätigung (`docs/AUTH_RECOVERY.md`), auch wenn Supabase bremst |

## Anmeldung und „Passwort vergessen?“

Anmeldung, Registrierung und „Passwort vergessen?“ gehen direkt vom Browser an Supabase Auth, nicht über unsere Worker. Eine Bremse in unseren Workern wäre deshalb wirkungslos: Wer angreift, ruft Supabase Auth mit dem öffentlichen Key einfach direkt auf. Die wirksame Bremse ist die von Supabase Auth selbst. Sie zählt pro IP-Adresse (Mails zusätzlich pro E-Mail-Adresse) und ist immer aktiv:

| Endpunkt | Grenze im Dashboard | Supabase-Standard |
|---|---|---|
| Anmelden mit Passwort (`/token?grant_type=password`) | „Rate limit for token refreshes“ | 150 Anfragen pro 5 Min. und IP, **gemeinsam** mit allen Token-Erneuerungen (`/token?grant_type=refresh_token`) |
| Registrieren (`/signup`) | „Rate limit for sign ups and sign ins“ | 30 pro 5 Min. und IP, dazu eine Bestätigungs-Mail pro Adresse und Minute |
| „Passwort vergessen?“ (`/recover`) | „Rate limit for sign ups and sign ins“ | 30 pro 5 Min. und IP (gemeinsam mit `/signup`, `/otp`, `/magiclink`, `/resend`, `/user`), dazu ein Link pro Adresse und Minute |
| Link prüfen (`/verify`) | „Rate limit for token verifications“ | 30 pro 5 Min. und IP |
| Alle Auth-Mails zusammen | „Rate limit for sending emails“ | so viele pro Stunde, wie eingestellt (`docs/AUTH_RECOVERY.md`, Schritt 3) |

Wichtig: Trotz des Namens zählt „Rate limit for sign ups and sign ins“ **nicht** die Anmeldung mit Passwort. Passwort-Raten bremst allein die Token-Grenze (150 pro 5 Min. und IP), und die lässt sich nicht senken, ohne die Sitzungsverlängerung der Küchen- und Kassengeräte hinter einem Anschluss zu stören. Wirksam gegen Passwort-Raten sind erst Captcha und Konto-Sperre (siehe offene Punkte).

Empfohlen nach dem Deploy (Supabase-Dashboard → Authentication → **Rate Limits**, Produktion und Staging):

- „Rate limit for sign ups and sign ins“: **30** pro 5 Min. und IP lassen oder auf 20 senken. Das bremst Registrierung und „Passwort vergessen?“, nicht die Anmeldung.
- „Rate limit for token verifications“: 30 pro 5 Min. und IP lassen.
- „Rate limit for token refreshes“: **nicht** unter 150 senken. Diese Grenze bremst die Anmeldung mit Passwort, zählt aber auch die automatische Sitzungsverlängerung aller Küchen- und Kassengeräte hinter einem Anschluss.
- „Rate limit for sending emails“: so hoch, wie Resend es erlaubt (Start: 100 pro Stunde). Ist er zu niedrig, kann ein Angreifer mit „Passwort vergessen?“ für fremde, bestehende Adressen das Kontingent für alle verbrauchen.
- Authentication → Providers → Email: „Minimum interval between emails“ (Standard 60 Sekunden) nicht senken.

Den Wert vorher und nachher mit Datum im Vault-Log festhalten.

## Unbezahlte Online-Bestellungen laufen ab

Eine Stripe- oder PayPal-Bestellung entsteht, bevor bezahlt ist. Bricht der Kunde ab (oder wollte nie zahlen), blieb sie bisher für immer als „neu“ in der Bestellliste stehen. Der Zahlungsabgleich räumte nur Bestellungen mit gestartetem Checkout auf.

Jetzt storniert `expire_unpaid_online_orders_v1` solche Bestellungen. Sie läuft im Cron des Ordering-Workers alle 5 Minuten zusammen mit dem Zahlungsabgleich, also nur mit `RECONCILIATION_ENABLED=true` und gültiger Zahlungskonfiguration (`docs/BETRIEB_MONITORING.md`). Eine Bestellung läuft ab, wenn alles zutrifft:

- Zahlart Stripe oder PayPal, Status „neu“ (vom Restaurant nicht angenommen), Zahlung offen oder fehlgeschlagen,
- älter als **4 Stunden** (eine PayPal-Freigabe gilt bis zu 3 Stunden, eine Stripe-Sitzung rund 31 Minuten),
- kein gültiger Gast-Token und kein Zahlungsversuch, der jünger als 4 Stunden ist,
- keine gestartete PayPal-Erfassung und kein Zahlungsversuch, den der Abgleich noch klären muss (reserviert, Stripe-Sitzung ohne Ergebnis, bezahlt).

Die Bestellung bekommt den Status „storniert“ und `orders.payment_expired_at`. Es geht **keine** E-Mail an den Kunden. Eine abgelaufene PayPal-Bestellung lässt sich nicht mehr erfassen; kommt bei Stripe doch noch eine Zahlung an, markiert die bestehende Logik sie zur Erstattung (DEV-002 F-05). Pro Lauf höchstens 200 Bestellungen, die ältesten zuerst.

## Einstellungen im Admin, per API und KI

Admin → **Einstellungen** → „Schutz vor Missbrauch“ (nur Inhaber und Admins). Dort stehen die Grenzen für Bestellungen pro Anschluss, die Zahl der abgewiesenen Bestellversuche (24 Std. und 7 Tage) und die Zahl der automatisch stornierten unbezahlten Online-Bestellungen (7 Tage). Bis zu 3 Regeln, Anzahl 1 bis 1000, Zeitraum 1 Minute bis 24 Stunden. „Grenzen speichern“ ist erst nach einer Änderung möglich; ein Betrieb auf dem Plattform-Standard folgt ihm also weiter, bis wirklich eigene Werte gespeichert werden. „Plattform-Standard verwenden“ löscht die eigenen Werte; dasselbe passiert, wenn alle Regeln entfernt und gespeichert werden (eine Bestellung ganz ohne Grenze gibt es nicht).

Die Oberfläche benutzt dieselben RPCs, die eine API oder eine KI mit dem Token eines Inhabers oder Admins aufruft. Jede Änderung landet in `tenant_admin_audit_events` (Aktion `abuse_protection.updated`, mit vorher/nachher und `source` admin_ui, api oder ai):

```sql
select public.get_abuse_protection_v1('<tenant-id>');
select public.set_abuse_protection_v1('<tenant-id>',
  '{"orderCreate":[{"subject":"ip","maxHits":20,"windowSeconds":600},{"subject":"ip","maxHits":80,"windowSeconds":86400}]}', 'api');
-- zurück zum Plattform-Standard (auch mit einer leeren Liste):
select public.set_abuse_protection_v1('<tenant-id>', '{"orderCreate":null}', 'api');
```

## Plattform-Grenzen ändern (nur Betreiber)

Die Standardwerte und die plattformweiten Grenzen (Zahlung starten, Adressvorschläge, Einladungen) stehen in `public.rate_limit_rules` mit `tenant_id is null`. Im SQL-Editor:

```sql
select action, subject, max_hits, window_seconds from public.rate_limit_rules where tenant_id is null order by 1, 2, 4;
update public.rate_limit_rules set max_hits = 20 where tenant_id is null and action = 'invitation_accept' and window_seconds = 600;
```

Eine Oberfläche dafür gibt es noch nicht (siehe offene Punkte).

## Protokoll und Datenschutz

- Es wird **keine** IP-Adresse gespeichert oder geloggt. Die Zähler (`rate_limit_counters`) enthalten nur einen HMAC-SHA256 aus Vorgang, Restaurant, Zeitraum und Wert, mit einem Schlüssel, der die Datenbank nie verlässt (`rate_limit_secret`). Abgelaufene Zähler werden laufend gelöscht.
- Abgewiesene Anfragen zählt `rate_limit_denials` pro Restaurant (bei plattformweiten Vorgängen leer), Vorgang, Art (`ip`) und Stunde, ohne jeden Personenbezug. Einträge älter als 90 Tage werden gelöscht.
- In den Worker-Logs erscheint eine abgewiesene Anfrage als `api_request` mit `status: 429` und `errorClass: "rate_limited"`. Der Ablauf-Job schreibt `job: "order_expiry"` mit der Anzahl.
- Tabellen und Hilfsfunktionen sind für `anon` und `authenticated` gesperrt; Restaurants sehen nur ihre eigenen Zahlen über `get_abuse_protection_v1`.

## Einrichtung und Abnahme

1. Migration `202610191701_abuse_protection.sql` einspielen (Staging zuerst, `docs/STAGING.md`), **vor** dem Deploy der Worker. Ein Worker ohne Migration lässt alle Anfragen durch und loggt `rate_limit_unavailable`.
2. Ordering- und Admin-Worker deployen.
3. Prüfen, dass die Supabase-API die echte Client-Adresse sieht (Antwort nur Ja/Nein, nie die Adresse):
   ```sh
   curl -s -X POST "https://<projekt-ref>.supabase.co/rest/v1/rpc/rate_limit_diagnostics_v1" \
     -H "apikey: <anon-key>" -H "content-type: application/json" -d '{}'
   ```
   Erwartet: `{"apiRequest": true, "clientAddressSeen": true}`. Bei `false` greift die Bremse für Bestellungen nicht: dann bitte melden.
4. Supabase-Auth-Grenzen wie oben prüfen und festhalten.
5. Admin → Einstellungen: Abschnitt „Schutz vor Missbrauch“ erscheint für Inhaber und Admins, Standardwerte stehen drin.

## Offene Punkte

- **Captcha (Cloudflare Turnstile)** für Kasse, Anmeldung, Registrierung und „Passwort vergessen?“. Braucht einen Site-Key, den der Betreiber in Cloudflare anlegt, und die Einstellung „Bot and Abuse Protection“ in Supabase Auth. Erst damit ist auch der direkte Aufruf von Supabase Auth an einen Menschen gebunden.
- **Oberfläche für Plattform-Grenzen** (Zahlung starten, Einladungen, Standardwerte) im späteren Superadmin-Bereich, auditiert wie `set_platform_alert_settings_v1`. Heute nur per SQL.
- **Supabase-Auth-Grenzen per API setzen** (Management API) statt im Dashboard, damit auch das durch eine KI bedienbar und versioniert ist.
- **Konto-Sperre nach Fehlversuchen** pro Konto (Supabase „Password Verification Attempt“-Hook, ab Team-Plan).
- **Alarm bei Angriffswellen**: viele Ablehnungen in kurzer Zeit als Signal in `ops_health_snapshot` und im Betriebsalarm.
- **Bestellliste im Admin** lädt die letzten 150 Bestellungen, auch stornierte. Nach einer Welle von Fake-Bestellungen können ältere echte Bestellungen aus der Liste rutschen; abgelaufene Bestellungen auszublenden wäre hilfreich.
