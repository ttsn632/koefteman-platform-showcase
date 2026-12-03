# Kunden und Newsletter (Double-Opt-in)

Im Admin gibt es eine neue Gruppe **Kunden** mit zwei Seiten: **Kunden** (Kundenliste als Grundlage für ein CRM) und **Newsletter** (E-Mail-Liste mit Double-Opt-in). Beides ist mandantenfähig, nur für Inhaber und Admins sichtbar und über dieselben auditierten Datenbankfunktionen auch per API oder KI bedienbar. Newsletter **verschicken** gehört nicht dazu: Es gibt nur die Liste, die Einwilligungen mit Nachweis und die Abmeldung.

Migrationen: `supabase/migrations/202610281002_customers_newsletter.sql`, `supabase/migrations/202610281201_list_customers_stable_sort_newsletter_cycle.sql` (stabile Sortierung der Kundenliste und Zeitstempel nach Neu-Anmeldung), `supabase/migrations/202611031601_newsletter_customer_account.sql` (Reiter Newsletter unter Mein Konto). Code: `apps/ordering/src/worker.ts` (Routen `/api/newsletter/*`), `apps/ordering/src/newsletterMail.ts`, `apps/ordering/src/newsletter.ts`, `apps/ordering/src/NewsletterViews.tsx`, `apps/ordering/src/CustomerAccount.tsx`, `apps/admin/src/customerModel.ts`, `apps/admin/src/Customers.tsx`, `apps/admin/src/NewsletterSettings.tsx`. Tests: `supabase/tests/customers_newsletter/run.sh`, `apps/ordering/tests/newsletter.test.mjs`, `apps/ordering/tests/account-newsletter.test.mjs`, `apps/admin/tests/customers-newsletter.test.mjs`.

## 1. Kundenliste (Kunden → Kunden)

Es gibt keine eigene Kundentabelle für das CRM. Die Liste entsteht aus dem, was schon da ist:

- **Kundenkonten** (`public.customers`), auch ohne Bestellung.
- **Gäste:** jede E-Mail-Adresse aus Bestellungen ohne Kundenkonto. Name und Telefon kommen aus der neuesten Bestellung dieser Adresse. Bestellt ein Gast mit der Adresse eines Kundenkontos, zählt die Bestellung für das Konto.
- Bestellungen ohne E-Mail und ohne Konto (z. B. Theke) erscheinen nicht.

Gezählt werden Bestellungen wie in den Marketing-Statistiken: nicht storniert, nicht erstattet, Zahlung nicht fehlgeschlagen. Umsatz ist die Summe ihrer Endbeträge nach Rabatten. Pro Kunde zeigt die Liste Name, E-Mail, Telefon, Anzahl Bestellungen, Umsatz, erste und letzte Bestellung, bei Konten das Registrierdatum und den **Newsletter-Status** der Adresse (angemeldet, wartet auf Bestätigung, abgemeldet oder nie angemeldet) als Marketing-Einwilligung.

Filter: Kundenkonten oder Gäste, Newsletter-Status; Suche in Name, E-Mail und Telefon; Sortierung nach letzter Bestellung, Umsatz, Anzahl oder Name; 50 je Seite. Bei Gleichstand bricht die Sortierung über Name, E-Mail und Kunden-ID, damit Offset-Seiten und KI/API-Abrufe fest bleiben. Die Suche läuft erst mit Enter (Leeren des Felds zeigt einmal wieder die ganze Liste), damit jeder Abruf genau ein Eintrag im Abrufprotokoll ist. Es gibt keinen Export und keine Weitergabe an Dritte.

## 2. Newsletter mit Double-Opt-in

### Einschalten

Die Anmeldung im Shop ist **aus**, bis ein Inhaber oder Admin sie unter Kunden → Newsletter einschaltet. Vorher:

1. Den Newsletter in die **Datenschutzerklärung** aufnehmen (Admin → Rechtstexte): Zweck (Angebote, Aktionen, Neuigkeiten per E-Mail), Rechtsgrundlage Einwilligung (Art. 6 Abs. 1 lit. a DSGVO), Double-Opt-in mit Protokoll (Zeitpunkt, Herkunft, Einwilligungstext, verschlüsselter Fingerabdruck des Internetanschlusses), Versand über Resend, Widerruf jederzeit über den Abmeldelink, Löschung unbestätigter Anmeldungen nach spätestens 32 Tagen.
2. Absender: Mit eigener, verifizierter E-Mail-Domain (Benachrichtigungen) geht die Bestätigungs-E-Mail von deren Absenderadresse. Sonst braucht der Ordering-Worker den Plattform-Absender `NEWSLETTER_FROM` (Secret, z. B. `"Köfteman" <newsletter@koefteman.example>` auf einer bei Resend verifizierten Domain). `RESEND_API_KEY` ist schon für die Bestell-E-Mails gesetzt.

Ausschalten nimmt nur die Anmeldung aus dem Shop. Die Liste bleibt, Bestätigungs- und Abmeldelinks funktionieren weiter.

### Anmeldung im Shop

- **Kasse:** unter den Kundendaten ein Kästchen mit dem Einwilligungstext, **nie vorausgewählt**. Ist es angehakt, geht die Anmeldung mit der E-Mail der Bestellung raus, sobald die Bestellung angelegt ist (bei Online-Zahlung kurz vor der Weiterleitung, `keepalive`). Die Bestellung hängt nie davon ab.
- **Seite `/newsletter`:** E-Mail und dasselbe Kästchen. Der Fuß der Speisekarte verlinkt sie, solange die Anmeldung eingeschaltet ist.
- **Mein Konto → Newsletter:** Der Reiter erscheint nur, solange die Anmeldung eingeschaltet ist (`get_my_newsletter_v1`). Er zeigt den Status der bestätigten E-Mail-Adresse des Kontos: **Nicht angemeldet**, **Bestätigung ausstehend** (mit Hinweis, wenn der Link abgelaufen ist) oder **Angemeldet**.
  - Anmelden: dasselbe Kästchen, nie vorausgewählt, und derselbe Ablauf über `/api/newsletter/subscribe` mit Herkunft `account`. Der Worker prüft dafür die Sitzung des Kunden bei Supabase Auth und meldet immer die bestätigte Adresse des Kontos an, nie eine aus der Anfrage; das Protokoll speichert das Konto (`actor_user_id`). Ohne bestätigte Adresse gibt es keine Anmeldung.
  - Wartet die Anmeldung, schickt „Link erneut senden“ (wieder mit angehaktem Kästchen) einen neuen Link; die Grenzen unten gelten wie überall. „Anmeldung zurückziehen“ beendet sie.
  - Abmelden: ein Klick (`unsubscribe_my_newsletter_v1`), wie der Abmeldelink, mit Herkunft `account` und dem Konto im Protokoll. Funktioniert auch, wenn die Anmeldung inzwischen ausgeschaltet ist (der Reiter ist dann ausgeblendet; der Link in jeder E-Mail bleibt).

Einwilligungstext (Version `nl-2026-10-28`, aus der Datenbank, `newsletter_consent_text`):

> Ja, ich möchte den Newsletter von {Restaurant} mit Angeboten, Aktionen und Neuigkeiten per E-Mail erhalten. Die Anmeldung gilt erst, wenn ich sie über den Link in der Bestätigungs-E-Mail bestätige. Ich kann sie jederzeit über den Abmeldelink in jeder E-Mail widerrufen. Details in der Datenschutzerklärung.

Der Shop zeigt genau diesen Text und schickt seine Version mit. Eine Anmeldung mit einer anderen Version wird abgelehnt („Bitte lade die Seite neu“). Ein neuer Wortlaut braucht also eine neue Version in einer Migration.

### Ablauf

1. Anmeldung: Der Ordering-Worker fragt `request_newsletter_subscription_v1`. Die Adresse steht danach mit Status **wartet** in der Liste; die Bestätigungs-E-Mail (Resend) enthält den Link `/newsletter/bestaetigen#token=…`, gültig **48 Stunden**, und den Abmeldelink.
2. Der Shop antwortet immer gleich („Bitte bestätige … in der E-Mail“), egal ob die Adresse neu ist, schon wartet oder schon angemeldet ist. Niemand erfährt so, wer auf der Liste steht. Eine bestätigte Adresse bekommt keine weitere E-Mail; eine wartende bekommt bei erneutem Anmelden sofort einen neuen Link, der den alten ersetzt.
3. Bestätigung: Die Seite zeigt „ANMELDUNG BESTÄTIGEN“. Erst der Klick bestätigt, damit eine Link-Vorschau des E-Mail-Programms nichts auslöst. Danach Status **angemeldet**. Ein abgelaufener Link sagt „Link abgelaufen“ mit „Erneut anmelden“.
4. Abmelden: Jede E-Mail enthält `/newsletter/abmelden#token=…` (Knopf „ABMELDEN“, ohne Login) und den Header `List-Unsubscribe` mit One-Click (RFC 8058), den Gmail, Apple Mail und andere als „Abbestellen“ anbieten. Der Abmeldelink gilt dauerhaft für die Adresse. Abmelden beendet auch eine noch wartende Anmeldung; der alte Bestätigungslink funktioniert danach nicht mehr.
5. **Neu anmelden** nach einer Abmeldung geht nur über eine neue Bestätigung (Schritt 1 bis 3). Ab der erneuten Anmeldung (Status **wartet**) und nach der Bestätigung ist der Abmelde-Zeitstempel in Liste und Nachweis leer, damit AI/API-Antworten zum Status passen; das frühere Bestätigungsdatum bleibt bis zur neuen Bestätigung stehen.

Grenzen: pro Adresse 3 Anmeldungen pro Stunde und 5 pro Tag, pro Internetanschluss 10 in 10 Minuten und 30 pro Tag (`rate_limit_rules`, Aktion `newsletter_subscribe`, `docs/MISSBRAUCHSSCHUTZ.md`).

Tokens stehen nur im Fragment der Links (`#token=`), das keine Server-Logs sehen; die Datenbank speichert vom Bestätigungslink nur den SHA-256. Der Abmeldelink ist eine HMAC der Abonnenten-ID mit einem Schlüssel, der die Datenbank nie verlässt (`newsletter_secret`). Adresse und Tokens erscheinen in keinem Log.

### Nachweis (Einwilligungsprotokoll)

`newsletter_consent_events` hält jede Anmeldung, Bestätigung und Abmeldung mit Zeitpunkt, Herkunft (Kasse, Newsletter-Seite, Kundenkonto, Bestätigungslink, Abmeldelink, One-Click, Admin, API, KI), bei Anmeldung und Bestätigung dem gezeigten Text und seiner Version, und einer HMAC des Internetanschlusses (IPv4-Adresse bzw. IPv6-/64, pro Restaurant verschlüsselt, wie bei Missbrauchsschutz und Prüfliste; nie die Adresse selbst). Mit der IP-Adresse aus einem Provider-Protokoll lässt sich so später prüfen, ob die Anmeldung von diesem Anschluss kam. Admin-Abmeldungen speichern das handelnde Mitglied, Anmeldungen und Abmeldungen aus dem Kundenkonto das Konto.

Unter Kunden → Newsletter zeigt „Nachweis“ dieses Protokoll je Adresse.

### Aufbewahrung

- Bestätigte und abgemeldete Adressen bleiben mit ihrem Protokoll als Nachweis.
- Nie bestätigte Adressen löscht der Cron des Ordering-Workers (`purge_newsletter_v1`, alle 5 Minuten, Log-Zeile `cron_job` mit `job: newsletter_purge`) 30 Tage nach Ablauf ihres Links, samt Protokoll: Ohne Bestätigung gibt es keine Einwilligung nachzuweisen.
- Wird ein Restaurant gelöscht, fallen seine Liste und Protokolle mit.
- Wird ein Kundenkonto gelöscht, bleiben seine Protokolleinträge als Nachweis; sie verlieren nur den Bezug zum Konto (`actor_user_id` wird leer).

## 3. Rechte, Protokolle, API und KI

- **Nur Inhaber und Admins** sehen Kundenliste, Newsletter-Liste und Nachweis. Service, Küche, Fahrer und jede spätere Rolle bekommen nichts (die Funktionen prüfen ausdrücklich `owner` und `admin`). Ein gesperrtes Restaurant kann lesen, aber nichts ändern.
- Die Tabellen sind für die Data API gesperrt (`newsletter_*`), alles läuft über die Funktionen unten. Mandantentrennung: jede Funktion nimmt `p_tenant_id` und prüft die Mitgliedschaft in genau diesem Restaurant.
- **Abrufprotokoll** `tenant_data_access_events`: Jeder Abruf der Kundenliste, der Newsletter-Liste und eines Nachweises mit Mitglied, Rolle, Kanal (`admin_ui`, `api`, `ai`) und Filter (nie Suchbegriff oder Adresse). Inhaber und Admins können es lesen. Einträge werden nach 365 Tagen gelöscht.
- **Änderungsprotokoll** `tenant_admin_audit_events` (Team-Seite): `newsletter_settings.updated` (Anmeldung ein/aus) und `newsletter.unsubscribed` (nur die Abonnenten-ID).

Funktionen (Member-JWT, `p_source` = `admin_ui`, `api` oder `ai`):

| Funktion | Zweck |
|---|---|
| `list_customers_v1(p_tenant_id, p_search, p_kind, p_newsletter, p_sort, p_limit, p_offset, p_source, p_student)` | Kundenliste. `p_kind`: `all`, `account`, `guest`. `p_newsletter`: `all`, `confirmed`, `pending`, `unsubscribed`, `none`. `p_sort`: `last_order`, `revenue`, `orders`, `name`. `p_student` (seit `202611131601`, `docs/SCHUELERANGEBOT.md`): `all`, `student`, `not_student`; jede Zeile hat dazu `student`, `raffle` und `ageCheck`, die Zähler `students`. Höchstens 200 je Seite; Sortierung mit festem Tie-Break (Name, E-Mail, Kunden-ID). |
| `list_newsletter_subscribers_v1(p_tenant_id, p_status, p_search, p_limit, p_offset, p_source)` | Newsletter-Liste mit Zählern und Schalterstand. |
| `get_newsletter_subscriber_v1(p_tenant_id, p_subscriber_id, p_source)` | Eine Adresse mit ihrem Nachweis (ohne die HMAC selbst). |
| `set_newsletter_settings_v1(p_tenant_id, p_enabled, p_source)` | Anmeldung im Shop ein/aus. |
| `unsubscribe_newsletter_subscriber_v1(p_tenant_id, p_subscriber_id, p_source)` | Abmelden auf Wunsch der Person (z. B. per Telefon). |

Es gibt bewusst **keine** Funktion, die eine Adresse von Hand bestätigt oder einträgt (nur die Person selbst über ihren Link) und keine, die an die Liste schreibt oder E-Mails an mehrere Adressen schickt.

Nur für den Ordering-Worker (Service-Rolle): `request_newsletter_subscription_v1` (mit `p_actor_user_id` genau bei Herkunft `account`), `confirm_newsletter_subscription_v1`, `unsubscribe_newsletter_v1`, `purge_newsletter_v1`. Öffentlich: `get_newsletter_signup_v1(p_tenant_id)` (Schalter und Einwilligungstext für den Shop). Für angemeldete Kunden, nur die eigene bestätigte Adresse: `get_my_newsletter_v1(p_tenant_id)` (Status, Einwilligungstext und Version) und `unsubscribe_my_newsletter_v1(p_tenant_id)`.

## 4. Nicht enthalten

Versand von Kampagnen, Segmente, Abgleich mit externen CRM- oder Newsletter-Diensten, Export. Ein späterer Versand muss jede E-Mail mit dem Abmeldelink (`newsletter_unsubscribe_token`) und dem `List-Unsubscribe`-Header versehen und nur an `confirmed` schicken.
