# Vorführ-Modus und Rolle Verkäufer

Für Videos und Vorführungen: ein Schalter je Betrieb, mit dem Kundendaten auf allen Bildschirmen des Personals
unkenntlich werden, während Umsatz, Bestellungen und Abläufe echt bleiben. Dazu eine Rolle **Verkäufer** (`seller`),
die nur ansieht und Kundendaten immer unkenntlich sieht.

## Plan

1. **Eine Stelle maskiert: die Datenbank.** Alle Bildschirme lesen Bestellungen über `list_orders_v1`; die Kundenansichten
   (Kunden, Newsletter, Gewinnspiel, Prüfliste, Guthaben) über ihre bestehenden RPCs. Ist der Modus an (oder ruft ein
   Verkäufer), maskiert die Datenbank, bevor ein Wert den Server verlässt. Die gespeicherten Daten ändern sich nie:
   Modus aus heißt sofort wieder alles sichtbar.
2. **Der Schalter** liegt in Einstellungen → Vorführ-Modus. Nur der Inhaber eines aktiven Betriebs schaltet ihn
   (`set_tenant_demo_mode_v1`, auditiert als `demo_mode.updated`); jedes Mitglied liest ihn.
3. **Sichtbar an:** ein Streifen über jeder Seite des Admins und der Küche (kueche.…), dazu „Vorführ-Modus“ (beim
   Verkäufer „Nur ansehen“) in der Kopfleiste, die beim Scrollen stehen bleibt; ein Hinweis unten links auf dem
   Kundendisplay.
4. **Usta** bekommt aus der Datenbank ohnehin keine Kundendaten. Im Vorführ-Modus setzt der Worker in seine Antwort statt
   echter Werte nur deren unkenntliche Form ein.
5. **Verkäufer:** eigene Rolle, nur lesend, serverseitig durchgesetzt (Rollenlisten aller Schreib-Policies und RPCs,
   zusätzlich eine schreibgeschützte Transaktion je Data-API-Anfrage). Nur der Inhaber lädt ihn ein oder entfernt ihn.

## Was unkenntlich wird

| Wert | Form | Wo |
|---|---|---|
| Name | erster Buchstabe: `M***` (die Platzhalter `Theke`, `Telefon`, `Kiosk` bleiben) | Bestellungen (auch am Theken-Tablet), Küche, Lieferungen, Übersicht, Alarm, ⌘K-Suche, Kunden, Gewinnspiel (auch Eltern und wer die Zustimmung eingetragen hat), Prüfliste, Guthaben |
| Telefon | letzte zwei Ziffern: `+49 *** ** 12` (deutsche Nummer), sonst `+** *** ** 67` | wie oben; kein „Anrufen“-Link |
| E-Mail | `***@***` | Bestellungen, Kunden, Newsletter, Prüfliste |
| Lieferadresse | Straße und Hausnummer: „Straße ausgeblendet“; PLZ nur die ersten zwei Ziffern (`10***`); Ort bleibt; Zusatz (Etage) entfällt | Bestellungen, Lieferungen; kein „Navigation“-Link |
| Bestellnotiz | „Hinweis ausgeblendet“; eine Abholzeit darin bleibt (`· 18:30`, `· 18 Uhr`, `· in 20 Min.`), weil die Küche Telefonbestellungen danach plant | Bestellungen, Küche, Lieferungen |
| Kontakt-Schlüssel (`contact_email_key`, `contact_phone_key`) | leer | alle Bestell-Lesungen |
| E-Mails (Usta, `docs/USTA_MAIL.md`) | Absender und Empfänger `***@***`, Namen `M***`, „Betreff ausgeblendet“, „Zusammenfassung ausgeblendet“, kein Text, keine Anhang-Namen; Entwerfen, Bearbeiten, Verwerfen und Senden gesperrt (`demo_mode`); im Feed der Usta-App „Neue E-Mail an den Betrieb.“ | Seite E-Mails, Entwurfskarten im Chat (Admin und Usta-App), Usta-App |
| Usta-Antwort | Platzhalter werden zu `M***`, `+49 *** ** 12`, `***@***`, „Straße ausgeblendet“ (die Sternchen bleiben Text, kein Fettdruck: `agentAnswer.ts`) | Agent-Panel |

**Sichtbar bleiben:** Beträge und Umsatz, Artikel, Mengen, Optionen, der Zubereitungshinweis einer Position (für die
Küche, z. B. „extra scharf“), Bestellnummer, Zeiten, Status, Zahlart und Zahlstatus, Kanal, alle Abläufe und Knöpfe.

Die Theke selbst zeigt keine gespeicherten Kundendaten: was bei einer Telefonbestellung in Name und Telefon getippt
wird, ist die Eingabe der vorführenden Person.

Eine neue Spalte von `public.orders` muss in `demo_mask_order` beurteilt werden: `supabase/tests/demo_mode` prüft die
Spaltenliste und schlägt fehl, bis das geschehen ist.

## Bildschirm und Betrieb: was nicht maskiert wird

Der Modus betrifft **Bildschirme**, nicht den Betrieb. Bewusst unverändert:

- **Gedruckte Küchenbons, Fahrer-Bons und Belege.** Papier ist für Küche und Fahrer: der Netzdruck holt die Bestellung
  serverseitig (`claim_print_job_v1`), der Küchenbon über PassPRNT liest die gespeicherte Bestellung unmittelbar vor dem
  Druck (`orderReads.ts withStoredCustomerFields`), der Kassenbon kommt von HelloCash. **Den Drucker also nicht filmen.**
- **E-Mails und Nachrichten an Kunden** (Bestellbestätigung, Benachrichtigungen) und die **Kasse (HelloCash)**.
- **Der Shop und der Kiosk** für die Kunden: sie zeigen nur die eigenen Daten des Kunden bzw. keine.
- **Das Kundendisplay** zeigt nie Kundendaten; im Modus nur den Hinweis.
- **Lieferungen:** Fahrer sehen auf dem Bildschirm die unkenntliche Adresse; die echte steht auf dem Fahrer-Bon.
  Für den normalen Betrieb den Modus ausschalten.
- **Der Wissenskern** (Inhaber und Admin fragen eigene Dokumente) ist kein Kundenbildschirm und bleibt unverändert.
- **Was jemand selbst in eine Usta-Frage tippt**, geht pseudonymisiert an das Modell und kommt maskiert zurück; der
  Chat beginnt beim Einschalten leer, damit keine ältere Antwort einen Namen zeigt.

## Rolle Verkäufer (`seller`, „Verkäufer (nur lesen)“)

| Darf | Darf nicht |
|---|---|
| Übersicht (mit Umsatz des Tages), Bestellungen, Küche, Lieferungen ansehen, immer mit unkenntlichen Kundendaten (auch bei ausgeschaltetem Modus) | etwas ändern: Bestellungen, Status, Preise, Produkte, Einstellungen |
| Positionen der Bestellungen und das Sortiment lesen | kassieren, Zahlungen bestätigen, drucken, Theke, Bestellannahme pausieren |
| | Nachrichten oder Test-Mails senden, Usta, exportieren |
| | Kunden, Newsletter, Gewinnspiel, Prüfliste, Zahlungen, Belege, Integrationen, Schlüssel, E-Mail-Einstellungen, Team, Audit |

Durchgesetzt wird das serverseitig, in drei Schichten:

1. **Lesen:** keine direkte Lesung von `public.orders` (die Policy `orders_member_select` nennt `seller` nicht); nur
   `list_orders_v1`, das für einen Verkäufer immer maskiert. Kunden-, Zahlungs-, Beleg-, Einstellungs- und Team-Tabellen
   und -RPCs nennen ihre Rollen und `seller` nie.
2. **Schreiben:** jede Schreib-Policy und jedes schreibende RPC nennt seine Rollen; `seller` ist in keiner Liste.
   Zusätzlich ruft PostgREST vor jeder Data-API-Anfrage `seller_read_only_request()` (`pgrst.db_pre_request` der Rolle
   `authenticator`): ein Konto, das **nur** Verkäufer ist, bekommt eine schreibgeschützte Transaktion, auch in einer
   `SECURITY DEFINER`-Funktion, die jedem Mitglied etwas erlaubt. Ausgenommen ist nur das Annehmen einer Einladung
   (`accept_tenant_invitation_v1`, an den Token gebunden, legt nur die eigene Mitgliedschaft an). Wer auch im Betrieb
   arbeitet, nutzt für den Verkäufer-Zugang ein eigenes Login.
3. **Worker:** kein Endpunkt des Admin-Workers lässt `seller` zu (Zahlungen, Usta, Mails, Belege, Team, Personal); nur die
   Team-Einladung nennt die Rolle.

**Einladen und entfernen:** Team → Einladen → Rolle „Verkäufer (nur lesen)“. Nur Inhaber vergeben, ändern, widerrufen
oder entfernen diese Rolle (wie die Inhaber-Rolle, Hinweis `seller_role`); Admins sehen sie, können sie aber nicht ändern.

## Technik

Migrationen (nicht automatisch auf Produktion; Reihenfolge wie Dateiname, jede Datei eine Transaktion):

- `supabase/migrations/202612021901_seller_role_enum.sql`: Enum-Wert `seller` (eigene Datei, weil Postgres einen neuen
  Enum-Wert nicht in der Transaktion nutzt, die ihn anlegt).
- `supabase/migrations/202612021902_demo_mode.sql`: Tabelle `tenant_demo_mode` (nur `select` für Mitglieder, Schreiben nur
  über das RPC; in `supabase_realtime`), `tenant_demo_mode_on`, `customer_data_masked`, die Formen `demo_mask_name`,
  `_phone`, `_email`, `_address`, `_note`, `demo_mask_order`, `list_orders_v1`, `get_/set_tenant_demo_mode_v1`, und
  maskierend: `get_customer_display_v1` (`demoMode`), `list_customers_v1`, `newsletter_subscriber_json`,
  `list_student_raffle_v1`, `marketing_fraud_review_matches`, `get_marketing_fraud_v1`, `get_customer_credit_v1`.
- `supabase/migrations/202612021903_seller_role.sql`: Lesungen des Verkäufers (`order_items`), die Notizen der
  Zahlungswarnungen ohne Verkäufer, `seller_read_only_request` mit
  `alter role authenticator set pgrst.db_pre_request = 'public.seller_read_only_request'` und `notify pgrst, 'reload config'`,
  die Inhaber-Prüfung für `seller` in `tenant_member_change_check` und den Einladungs-RPCs.

`list_orders_v1(p_tenant_id, p_order_ids, p_since, p_until, p_limit, p_open_only)` liefert Zeilen von `public.orders` (neueste zuerst,
höchstens 5000; mit `p_open_only` für den Bestellalarm nur neue Bestellungen und fertige, noch nicht gesehene Lieferungen,
älteste zuerst, vor dem Limit ausgewählt), dieselben Zeilen wie `orders_member_select` plus alle für den Verkäufer; Spalten, Filter und Sortierung
wählt der Client wie auf der Tabelle (`apps/admin/src/orderReads.ts`). Nur solange die Migration fehlt (PostgREST `PGRST202` für
`list_orders_v1`, und `get_tenant_demo_mode_v1` fehlt ebenfalls oder meldet `masked: false`), liest der Admin die Tabelle
wie bisher; ist die Person maskiert, ist der Schalter nicht lesbar oder kommt ein anderer Fehler, zeigt das Board den
Lesefehler statt ungeschützter Kundendaten. Eine Realtime-Änderung trägt die gespeicherte Zeile: die Boards übernehmen daraus
nur Status und Zeiten, nie Kundenwerte (`orderDisplay.ts mergeLiveOrderRow`), und lesen gleich danach über
`list_orders_v1` nach.

Usta: `apps/admin/src/worker.ts customerDataMasked` liest `get_tenant_demo_mode_v1` unter dem JWT der Person (nicht
lesbar: maskiert) und übergibt `maskCustomerData` an `answerKitchenQuestion`, das `session.restore(text, { mask: true })`
aufruft (`packages/privacy/src/mask.ts`); die gestreamte Vorschau stellt mit derselben Maske wieder her
(`packages/agents/src/answerStream.ts answerPreview`).

## Tests

- `supabase/tests/demo_mode/run.sh`: Schalter nur für den Inhaber (mit Audit), jede Rolle liest maskiert bzw. echt,
  dieselben Zeilen wie auf der Tabelle, Kundenansichten maskiert, Verkäufer immer maskiert und ohne Kunden, Zahlungen,
  Belege, Einstellungen, Schlüssel und Team, jede Schreibung des Verkäufers abgelehnt (allein durch die Rollen und
  zusätzlich durch die schreibgeschützte Data-API-Anfrage; eine neue Einladung annehmen bleibt möglich), nur der
  Inhaber verwaltet Verkäufer, Spaltenliste von `orders`.
- `apps/admin/tests/demo-mode.test.mjs`, `packages/privacy/tests/restore.test.mjs`, `packages/agents/tests/kitchen.test.mjs`.
