# Handynummer bestätigen (ein Kundenkonto pro Person)

Neukunden-Angebote und Empfehlungsprämien soll jede Person nur einmal bekommen, auch wenn sie sich mit mehreren E-Mail-Adressen registriert. Dafür bestätigt ein Kundenkonto seine Handynummer mit einem Code per SMS. Eine bestätigte Nummer gehört danach zu genau einem Kundenkonto des Restaurants. Ein zweites Konto mit derselben Nummer kann sie nicht noch einmal bestätigen und bekommt deshalb nichts gratis.

Der Code ist fertig. Bis der Betreiber den SMS-Anbieter einrichtet (Abschnitt 8), sieht der Shop aus wie vorher: Es wird keine SMS verschickt, und Neukunden-Angebote funktionieren wie bisher.

Migration: `supabase/migrations/202610241801_phone_verification.sql` (danach stellt `supabase/migrations/202610241802_cart_promotions_priority.sql` die Aktions-Prioritäten im Preislauf wieder her). Code: `apps/ordering/src/worker.ts` (Route `/api/phone/send-code`), `apps/ordering/src/phoneVerification.ts`, `apps/ordering/src/PhoneVerificationViews.tsx`. Tests: `supabase/tests/phone_verification/run.sh`, `apps/ordering/tests/phone-verification.test.mjs`.

## 1. Entscheidung: Prüfung bei der ersten Prämie, nicht bei der Registrierung

Die Nummer wird verlangt, sobald ein Kunde etwas gratis bekommen soll, nicht schon beim Anlegen des Kontos. Gründe:

- **Bestellen bleibt frei.** Konten entstehen auch mitten im Checkout („Konto erstellen“) und über Google oder Apple (`docs/SOCIAL_LOGIN.md`). Eine SMS-Pflicht bei der Registrierung würde jede normale Bestellung mit Kundenkonto aufhalten, und bei einer Störung des SMS-Anbieters könnte sich niemand mehr registrieren. Gäste bestellen ohnehin ohne Konto.
- **Geprüft wird dort, wo betrogen wird.** Ein zweites Konto lässt sich anlegen, bringt aber nichts: Neukunden-Angebote und Empfehlungsprämien verlangen eine bestätigte Nummer, und dieselbe Nummer lässt sich im Restaurant nur einmal bestätigen.
- **Jede SMS kostet Geld.** So löst nur eine SMS aus, wer wirklich eine Prämie will.

Direkt nach der Registrierung zeigt Mein Konto trotzdem den Hinweis „Bestätige deine Handynummer …“. Wer möchte, bestätigt also sofort.

## 2. Entscheidung: eigene Anbindung statt Supabase-Telefon-Login

Supabase Auth kann eine Telefonnummer per SMS bestätigen (`phone_change`). Es passt hier aus vier Gründen nicht:

1. Dafür muss im Supabase-Projekt der Telefon-Anbieter eingeschaltet sein. Dann kann jeder mit dem öffentlichen Schlüssel des Shops über Supabase SMS an beliebige Nummern auslösen (Anmeldung per SMS-Code), auf unsere Kosten. Das ist das typische „SMS-Pumping“.
2. Supabase begrenzt SMS nur grob (pro Stunde für das ganze Projekt, pro IP-Adresse). Grenzen pro Nummer, pro Konto und pro Tag sowie die Beschränkung auf deutsche Handynummern gibt es dort nicht.
3. Supabase speichert die Nummer am Auth-Benutzer, also für die ganze Plattform. Ein Kundenkonto gibt es aber pro Restaurant.
4. Eingebaut sind nur Twilio, MessageBird, Vonage und Textlocal. Für einen deutschen Anbieter bräuchte es ohnehin einen eigenen Versand (Send SMS Hook).

Deshalb verschickt der Ordering-Worker die SMS selbst. Die Datenbank erzeugt und prüft den Code und zählt die Grenzen mit derselben Bremse wie die übrigen Grenzen (`docs/MISSBRAUCHSSCHUTZ.md`).

## 3. So funktioniert es für Kunden

- **Mein Konto → Daten → „Handynummer bestätigen“:** Nummer eingeben (vorbelegt mit der Telefonnummer des Kontos), „CODE PER SMS SENDEN“, den 6-stelligen Code eingeben, „BESTÄTIGEN“. Danach steht dort „Bestätigt: +49 1512 3456789“. Das Telefon schlägt den Code meist direkt über der Tastatur vor (`autocomplete="one-time-code"`). Die SMS ist eine einzige SMS (GSM-7, höchstens 160 Zeichen; Buchstaben außerhalb des GSM-Zeichensatzes im Restaurantnamen werden ersetzt, z. B. „Döner Paşa“ → „Döner Pasa“, Emojis entfallen): „482915 ist dein Bestätigungscode für Köfteman. Er gilt 10 Minuten. Gib ihn nicht weiter.“
- **Hinweis oben in Mein Konto,** solange eine bestätigte Nummer verlangt wird und fehlt, mit „JETZT BESTÄTIGEN“.
- **Warenkorb und Kasse:** Wartet ein Neukunden-Angebot auf die Nummer, steht dort „‚Neukunden 20 %‘ gibt es mit bestätigter Handynummer: Mein Konto → Daten → Handynummer bestätigen.“ Ein Gutschein dafür meldet „Dieser Gutschein gilt nur mit bestätigter Handynummer. Bestätige sie unter Mein Konto → Daten.“
- Der Code gilt **10 Minuten** und verträgt **5 Fehlversuche**. Ein neuer Code geht frühestens nach 60 Sekunden (der Knopf zählt herunter) und ersetzt den alten.
- **Nur deutsche Handynummern** (015x, 016x, 017x), in jeder üblichen Schreibweise: `0151 23456789`, `+49 151 23456789`, `0049…`, `+49 (0) 151 …`. Gespeichert wird `+4915123456789` (E.164).

| Situation | Text |
|---|---|
| Keine deutsche Handynummer | „Bitte gib eine deutsche Handynummer an, z. B. 0151 23456789.“ |
| Nummer gehört schon zu einem anderen Konto | „Diese Handynummer ist bereits mit einem anderen Kundenkonto bestätigt. Pro Person ist nur ein Kundenkonto möglich. Melde dich mit diesem Konto an oder wende dich an das Restaurant.“ |
| Zu viele Codes | „Zu viele Codes in kurzer Zeit. Bitte warte etwas und versuche es dann erneut.“ |
| Falscher Code | „Der Code stimmt nicht. Du hast noch 4 Versuche.“ |
| Abgelaufen oder 5-mal falsch | „Der Code ist abgelaufen. …“ bzw. „Der Code wurde zu oft falsch eingegeben. Bitte fordere einen neuen Code an.“ |
| SMS-Anbieter lehnt ab | „Die SMS konnte nicht verschickt werden. Bitte prüfe die Nummer oder versuche es später erneut.“ |
| Nicht eingerichtet, aber verlangt | „Die Bestätigung per SMS ist gerade nicht verfügbar. Bitte versuche es später erneut.“ |

## 4. Eine Nummer, ein Konto

- `customers.verified_phone` ist pro Restaurant eindeutig (Unique-Index). In einem anderen Restaurant derselben Plattform kann dieselbe Person ihre Nummer für ihr dortiges Konto bestätigen.
- Die bestätigte Nummer schreibt nur die Bestätigung selbst. Weder der Kunde noch Mitarbeitende können sie über die Datenbank-API setzen, ändern oder löschen (Trigger `customers_verified_phone_guard`). Die Telefonnummer unter „Daten“ bleibt frei änderbar; sie ist die Kontaktnummer für Bestellungen.
- Eine bestätigte Nummer lässt sich im Shop nicht wechseln („wende dich bitte an das Restaurant“). Sonst könnte jemand die Nummer bestätigen, die Prämie nehmen, die Nummer wechseln und sie für das nächste Konto wieder freimachen.
- **Nummer freigeben** (z. B. Kunde hat eine neue Nummer, und die alte gehört jetzt jemand anderem): nur der Plattformbetreiber im SQL-Editor, nach Rücksprache mit dem Restaurant:
  ```sql
  update public.customers set verified_phone = null, phone_verified_at = null
  where tenant_id = '<tenant-id>' and verified_phone = '+4915123456789';
  ```
- Wird ein Kundenkonto gelöscht, ist die Nummer wieder frei. Neukunden-Angebote bekommt sie trotzdem nicht noch einmal: Frühere Bestellungen behalten ihre Telefonnummer, und die Neukunden-Prüfung vergleicht sie mit der bestätigten Nummer (Abschnitt 5).

## 5. Neukunden-Angebote und Empfehlungsprämien

Der Schalter `phone_verification_config.required` (Abschnitt 8, Schritt 11) entscheidet, ob die bestätigte Nummer Pflicht ist. Er ist aus, bis der Betreiber ihn einschaltet, damit niemand ein Angebot verliert, bevor überhaupt ein Code verschickt werden kann.

Bei eingeschaltetem Schalter gilt im Preislauf (`cart_promotions`, `docs/AKTIONEN_COUPONS.md`):

- Neuer Grund `needs_verified_phone`: Eine Aktion „Nur Neukunden“ gilt nicht für ein Kundenkonto ohne bestätigte Nummer. Geprüft nach `needs_account` und vor `not_new_customer`. Die Bestellung lehnt einen solchen Gutschein mit dem Hinweis `coupon_needs_verified_phone` ab.
- Die bestätigte Nummer zählt bei der Suche nach früheren Bestellungen und Einlösungen mit (auch im Angebot `quote_cart_v1`, denn sie ist nachgewiesen). Wer also als Gast mit dieser Nummer schon bestellt hat, ist kein Neukunde mehr. Das gilt unabhängig vom Schalter.

Für andere Funktionen gibt es zwei Prüfungen (nur Service-Rolle und Datenbankfunktionen, nicht für Clients):

```sql
select public.customer_phone_verified('<tenant-id>', '<customer-id>');   -- hat das Konto eine bestätigte Nummer?
select public.customer_reward_phone_ok('<tenant-id>', '<customer-id>');  -- Schalter aus ODER Nummer bestätigt
```

**Empfehlungsprämien** (`docs/EMPFEHLUNGEN.md`): Bei eingeschaltetem Schalter liefert `referral_extra_hold_reasons` Halte-Gründe, und die Prämie wird zur Freigabe angehalten statt vergeben:

- `invitee_phone_unverified`: Das geworbene Konto hat keine bestätigte Nummer. Gilt für die Prämie des Geworbenen (bei der Registrierung mit dem Code) und für die Prämie des Werbenden (bei der qualifizierenden Bestellung); sonst könnte der Werbende sich selbst ausgedachte Konten werben.
- `referrer_phone_unverified`: Der Werbende hat bei der qualifizierenden Bestellung keine bestätigte Nummer.

Inhaber und Admins sehen die Gründe und geben erst frei, wenn die Nummern bestätigt sind (oder lehnen ab). Die gemeinsame Betrugsprüfung (E1) hängt ihre Gründe an dieselbe Funktion an, wenn sie gemergt wird. Weitere Funktionen rufen `customer_reward_phone_ok` auf, bevor sie etwas gutschreiben.

## 6. Kosten und Missbrauchsschutz

Jeder Code ist eine bezahlte SMS. Die Bremse zählt jeden Versand unter dem Vorgang `phone_code_send`, bevor eine SMS rausgeht:

| Zählt pro | Standard | Wozu |
|---|---|---|
| Handynummer (plattformweit) | 3 in 15 Min., 5 in 24 Std. | niemand bekommt SMS-Serien |
| Kundenkonto | 3 in 15 Min., 5 in 24 Std. | ein Konto probiert keine Nummernlisten durch |
| Anschluss (IPv4, IPv6 /64) | 6 in 15 Min., 20 in 24 Std. | ein Skript mit vielen Konten |
| ganze Plattform | 500 in 24 Std. | Obergrenze der SMS-Rechnung pro Tag (bei 7,5 ct höchstens 37,50 €); zählt nur Codes, die wirklich verschickt werden, abgelehnte Anfragen verbrauchen sie nicht |

Dazu: nur deutsche Handynummern (keine teuren Auslands- oder Sondernummern), nur angemeldete Kunden mit Kundenkonto im Restaurant, nur vom eigenen Shop (fremde `Origin` → 403). Ist die Plattform-Grenze erreicht, kann bis zum nächsten Tag niemand einen Code anfordern; Bestellen geht weiter. Ändern wie die anderen Plattform-Grenzen (`docs/MISSBRAUCHSSCHUTZ.md`), z. B.:

```sql
update public.rate_limit_rules set max_hits = 1000 where tenant_id is null and action = 'phone_code_send' and subject = 'platform';
```

Datenschutz: Die Zähler enthalten nur einen HMAC der Nummer, keine Nummer. Ein offener Code liegt als HMAC mit der Nummer in `phone_verification_codes`, solange er gilt (10 Minuten). Er wird beim Bestätigen gelöscht, sonst nach Ablauf vom Cron des Ordering-Workers (`purge_phone_verification_codes_v1`, alle 5 Minuten, Log-Zeile `cron_job` mit `job: phone_code_purge` und nur der Anzahl), also spätestens etwa 15 Minuten nach dem Versand. In den Worker-Logs stehen weder Nummer noch Code; ein Fehler des Anbieters erscheint als `sms_send_failed` mit dessen Rückgabecode (z. B. `code_500` = kein Guthaben).

## 7. Empfohlener Anbieter: seven.io

**seven communications GmbH & Co. KG**, Willestr. 4-6, 24103 Kiel (früher sms77). Gründe: Sitz und Verarbeitung in Deutschland, Auftragsverarbeitungsvertrag nach Art. 28 DSGVO als Vorlage verfügbar (<https://static.seven.io/documents/av-de-seven.pdf>), einfache REST-API mit API-Key, alphanumerischer Absender (z. B. „Koefteman“), Prepaid-Guthaben ohne Grundgebühr.

- **Preis:** Listenpreis 0,075 € netto pro SMS bis 160 Zeichen (laut seven.io, Stand Oktober 2026; der genaue Preis für deutsche Netze steht in der Länderpreisliste im Konto und ist vor dem Aufladen zu prüfen). Unser Text passt immer in eine SMS: Der Worker ersetzt im Restaurantnamen Buchstaben außerhalb des GSM-Zeichensatzes (ş → s, ğ → g, İ → I; ä, ö, ü, ß bleiben), lässt übrige Zeichen wie Emojis weg und kürzt ihn auf 40 Zeichen.
- **Beispielrechnung:** 300 Bestätigungen im Monat, 10 % mit zweitem Code: etwa 330 SMS ≈ 25 € netto.
- **Prepaid als Kostenbremse:** Ohne automatisches Aufladen ist das Guthaben eine harte Obergrenze. Ist es leer, meldet der Shop „Die SMS konnte nicht verschickt werden …“.

Alternative: GatewayAPI (OnlineCity ApS, Dänemark), ähnliche Preise. Dann braucht der Worker einen zweiten Versandweg (`sendSms` in `worker.ts`); eingebaut ist nur seven.

## 8. Einrichtung (Betreiber)

Schlüssel gehören nur in die Secrets des Workers, **nie** in einen Chat, eine Notiz, eine E-Mail oder das Repo.

1. **Konto anlegen:** <https://www.seven.io> → Registrieren als Geschäftskunde (Firma, Anschrift, USt-ID). E-Mail und Handynummer bestätigen.
2. **AVV abschließen:** Den Auftragsverarbeitungsvertrag von seven (Vorlage oben bzw. im Konto unter Einstellungen/Datenschutz) ausfüllen, unterschreiben, ablegen.
3. **Guthaben aufladen:** z. B. 20 € per Überweisung oder Karte. Automatisches Aufladen aus lassen. Falls angeboten, eine Warnung bei niedrigem Guthaben an die Betreiber-Adresse einrichten.
4. **Absendername festlegen:** höchstens 11 Zeichen, nur Buchstaben ohne Umlaute, Ziffern, Leerzeichen, Punkt oder Bindestrich, z. B. `Koefteman`. In Deutschland braucht ein alphanumerischer Absender keine Registrierung. Ein ungültiger Name wird ignoriert; dann zeigt das Telefon den Standard-Absender von seven.
5. **API-Schlüssel anlegen:** im Konto unter Entwickler → API-Schlüssel einen neuen Schlüssel nur für den Shop, wenn möglich nur mit SMS-Rechten. Nicht kopieren und irgendwo ablegen, sondern im nächsten Schritt direkt eingeben (und im Passwort-Manager aufbewahren).
6. **Migrationen einspielen:** `202610241801_phone_verification.sql` und direkt danach `202610241802_cart_promotions_priority.sql` (sonst fehlen im Preislauf die Aktions-Prioritäten) zuerst in Staging, dann in Produktion (`docs/STAGING.md`), **vor** dem Deploy des Workers.
7. **Ordering-Worker deployen** (`docs/CLOUDFLARE_DEPLOYMENT.md`).
8. **Secrets setzen** (das Terminal fragt den Wert verdeckt ab; ein Secret erzeugt sofort ein neues Deployment):
   ```sh
   npx wrangler secret put SMS_PROVIDER --config apps/ordering/wrangler.jsonc --env=""   # Eingabe: seven
   npx wrangler secret put SMS_API_KEY  --config apps/ordering/wrangler.jsonc --env=""   # der Schlüssel aus Schritt 5
   npx wrangler secret put SMS_SENDER   --config apps/ordering/wrangler.jsonc --env=""   # z. B. Koefteman
   ```
   Staging: dasselbe mit `--env staging` und einem eigenen Schlüssel. Alternativ im Dashboard: Worker → Settings → Variables and Secrets → Add → Typ **Secret**.
9. **Prüfen:** `curl -s https://koefteman.de/api/phone/status` antwortet `{"enabled":true}`. Die Detailansicht von `/api/health` (mit `x-health-token`) meldet `"phoneVerification":true`. Dann im Shop (zuerst Staging) mit einem Testkonto die eigene Nummer bestätigen: SMS kommt an, Absender stimmt, „Bestätigt“ erscheint. Mit einem zweiten Testkonto dieselbe Nummer versuchen: „bereits mit einem anderen Kundenkonto bestätigt“.
10. **Datenschutzerklärung ergänzen** (Abschnitt 9) und seven in die Liste der Unterauftragsverarbeiter aufnehmen (`docs/UNTERAUFTRAGSVERARBEITER.md`).
11. **Pflicht einschalten** (SQL-Editor, Produktion und Staging):
    ```sql
    update public.phone_verification_config set required = true, updated_at = now();
    ```
    Ab jetzt gelten Neukunden-Angebote und Empfehlungsprämien nur mit bestätigter Nummer.

**Abschalten:** zuerst die Pflicht (`required = false`), dann `npx wrangler secret delete SMS_API_KEY --config apps/ordering/wrangler.jsonc --env=""`. Bestätigte Nummern bleiben gespeichert. Einen kompromittierten Schlüssel bei seven löschen und einen neuen als Secret setzen.

## 9. Datenschutzerklärung

Die Datenschutzerklärung ist ein Rechtstext des Restaurants (`docs/LEGAL_TEXTS.md`). Vor Schritt 11 muss sie die SMS-Bestätigung nennen. Bei IT-Recht Kanzlei im Mandantenportal nach einem Baustein für „SMS-Versand / Verifizierung der Telefonnummer“ suchen, sonst den folgenden Vorschlag nach Prüfung durch den Rechtsberater einfügen (keine Rechtsberatung):

> **Bestätigung deiner Handynummer per SMS**
>
> Neukunden-Angebote und Prämien für Empfehlungen gibt es pro Person nur einmal. Damit das so bleibt, bitten wir dich, deine Handynummer in deinem Kundenkonto zu bestätigen. Dazu schicken wir dir einen sechsstelligen Code per SMS, den du in deinem Kundenkonto eingibst. Eine bestätigte Handynummer kann bei uns nur zu einem Kundenkonto gehören.
>
> Wir verarbeiten dafür deine Handynummer, den Zeitpunkt der Bestätigung und, solange der Code gilt (zehn Minuten), einen verschlüsselten Wert des Codes zusammen mit der Nummer, an die er ging; beides löschen wir spätestens etwa 15 Minuten nach dem Versand. Zum Schutz vor Missbrauch zählen wir, wie oft für eine Nummer, ein Konto und einen Internetanschluss Codes angefordert werden; dabei speichern wir weder die Nummer noch die IP-Adresse im Klartext, sondern nur einen nicht umkehrbaren Prüfwert, der nach Ablauf des Zeitraums gelöscht wird. Die bestätigte Nummer speichern wir, solange dein Kundenkonto besteht.
>
> Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO (Teilnahme an Neukunden-Angeboten und Empfehlungsprämien auf deinen Wunsch) sowie unser berechtigtes Interesse, diese Vorteile vor Mehrfachnutzung zu schützen (Art. 6 Abs. 1 lit. f DSGVO). Die Bestätigung ist freiwillig; ohne sie kannst du weiterhin bestellen, erhältst aber keine Neukunden-Angebote und Empfehlungsprämien.
>
> Für den Versand der SMS setzen wir die seven communications GmbH & Co. KG, Willestr. 4-6, 24103 Kiel, als Auftragsverarbeiter ein. Sie erhält deine Handynummer und den Text der SMS (Code und Name des Restaurants). Mit ihr besteht ein Vertrag zur Auftragsverarbeitung nach Art. 28 DSGVO.

Die Seite „Cookies“ (`/cookies`) braucht keinen neuen Eintrag: Der Shop speichert für die Bestätigung nichts im Browser.

## 10. Schnittstelle

| Route / RPC | Wer | Anfrage | Antwort |
|---|---|---|---|
| `GET /api/phone/status` | Shop | | `{"enabled":true\|false}` |
| `POST /api/phone/send-code` | angemeldeter Kunde (`Authorization: Bearer <access token>`) | `{"tenantId","phone"}` | `{"enabled":true,"sent":true,"phone":"+49…","expiresInSeconds":600}`; Fehler 400 (Nummer/Eingabe), 401 (nicht angemeldet), 403 (fremde Herkunft), 404 (kein Kundenkonto), 409 (`already_verified`, `phone_taken`), 429 (mit `Retry-After`), 502 (Anbieter), 503 (aus, Datenbank oder Auth nicht erreichbar) |
| `verify_phone_code_v1(tenant, code)` | angemeldeter Kunde | | `{"status"}`: `verified` (mit `phone`), `invalid_code`, `wrong_code` (mit `attemptsLeft`), `too_many_attempts`, `no_code`, `phone_taken`, `no_customer` |
| `get_phone_verification_v1(tenant)` | alle | | `{"required","verified","phone","pendingPhone","pendingExpiresAt"}` |
| `start_phone_verification_v1(tenant, user, phone, ip)` | nur Service-Rolle (Worker) | | `{"status"}`: `ok` (mit `code`, `phone`, `tenantName`), `invalid_phone`, `no_customer`, `already_verified`, `rate_limited`, `phone_taken` |
| `purge_phone_verification_codes_v1()` | nur Service-Rolle (Worker-Cron, alle 5 Minuten) | | `{"deleted"}`: Anzahl gelöschter abgelaufener Codes |
| `customer_phone_verified`, `customer_reward_phone_ok` | nur Service-Rolle und Datenbankfunktionen | `(tenant, customer)` | `boolean` |

Alle Worker-Antworten haben `cache-control: no-store`. Die SMS geht an `https://gateway.seven.io/api/sms` mit `to` (ohne `+`), `text` und `from`; der Worker gibt keinen Header des Browsers weiter.

## 11. Tests

- `supabase/tests/phone_verification/run.sh` (Docker, ohne Netzwerk): Rechte, Schreibweisen der Nummer, Code senden und prüfen, Fehlversuche und Ablauf, eine Nummer pro Konto und Restaurant (auch wenn ein anderes Konto zwischendurch bestätigt), alle vier Grenzen (abgelehnte Anfragen zählen nicht für die Plattform-Grenze), Löschen abgelaufener Codes, Schutz der bestätigten Nummer gegen Kunde und Mitarbeitende, Status für den Shop, Neukunden-Aktionen mit Schalter an und aus.
- `apps/ordering/tests/phone-verification.test.mjs`: Worker mit nachgebildetem Supabase und seven (keine echte SMS): aus ohne Secrets, Versand mit Code in einer SMS, Löschen abgelaufener Codes bei jedem Cron-Lauf, deutsche Fehlertexte, kein Versand ohne Anmeldung oder von fremden Seiten, Anbieterfehler; nichts davon schreibt Nummer, Code oder Schlüssel ins Log. Client-Modul und der ganze Ablauf im Browser (jsdom).

## 12. Offene Punkte

- Schalter und Freigabe einer Nummer pro Restaurant im Admin (heute SQL des Betreibers); Anzeige „Nummer bestätigt“ in einer späteren Kundenansicht des Admins.
- Die Angebotskarten sagen weiter „Für Neukunden mit Kundenkonto“; den Hinweis auf die Handynummer zeigen Warenkorb und Kasse.
- Absendername pro Restaurant (heute ein `SMS_SENDER` für die Plattform).
- Handynummern aus Österreich und der Schweiz, falls ein Restaurant dort Kunden hat.
- Captcha (Cloudflare Turnstile) vor dem Code-Versand, falls trotz der Grenzen SMS-Pumping auffällt.
