# Rolle „Kasse“

Stand: 28.10.2026. Neben Küche und Fahrer gibt es einen dritten Zugang für den Betrieb: die **Kasse**. Gedacht ist ein Tablet im Kassenbereich, auf dem **Bestellungen** immer offen bleibt. Über dem Grill hängt das Küchen-Tablet mit der Rolle **Küche**, auf dem die Küchenansicht offen bleibt.

Migrationen: `supabase/migrations/202610281101_cashier_role_enum.sql` (neuer Wert `cashier` der Rolle `user_role`) und `supabase/migrations/202610281102_cashier_role.sql` (Rechte). Zwei Dateien, weil Postgres einen neuen Enum-Wert nicht in derselben Transaktion benutzen lässt, in der er angelegt wurde. Jede Migrationsdatei läuft als eine Transaktion.

## Was die Kasse darf

Im Admin heißt die Rolle **Kasse**, in Datenbank, API und Audit `cashier`.

| Bereich | Kasse |
|---|---|
| **Bestellungen** (Startseite) | alle Bestellungen des Betriebs mit Positionen sehen, annehmen (inkl. Neue-Bestellung-Alarm), Status und Zubereitungszeit setzen, Bar-/Kartenzahlung bestätigen, Zahlungsmeldungen entscheiden, Bon drucken und **Erneut drucken**, Autodruck neuer Online-Bestellungen |
| **Theke** | Bestellungen anlegen und kassieren, unbezahlte stornieren |
| **Küche** | Küchenansicht ansehen; das eigene Alarm-Gerät benennen und einstellen |
| **Arbeitszeiten** | Stempeluhr: Mitarbeiter stempeln mit ihrer persönlichen PIN (`docs/ZEITERFASSUNG.md`); keine Monatsliste, keine Korrekturen, keine PINs |
| Belege | wie Service: Bon und MwSt.-Aufstellung jeder Bestellung (Abholung und Lieferung), HelloCash-Belege anstoßen und drucken |

Nicht erlaubt (Datenbank und Admin-Worker lehnen ab, der Admin zeigt es gar nicht erst an): Übersicht mit Tagesumsatz, Sortiment und Preise (auch „ausverkauft“), Kunden und Kundenliste, Newsletter, Zahlungsdaten, Guthabenkonto der Kunden (nur das bei einer Bestellung eingelöste Guthaben ist sichtbar), Aktionen und Marketing, Statistiken, Belege-Eingang, Integrationen, E-Mail- und Benachrichtigungseinstellungen, Bestellannahme pausieren, Lieferboard, Einstellungen, Team, Bestellungen löschen oder Beträge ändern. Wie bei Service und Küche bleiben freie Positionen an der Theke und das Storno einer bezahlten Theken-/Telefonbestellung Inhaber und Admin vorbehalten. Bei einem gesperrten Betrieb kann die Kasse wie jede Rolle nur noch lesen.

## Startseite

Der Admin merkt sich die zuletzt geöffnete Seite pro Gerät. Ist auf dem Gerät noch keine Seite der Kasse gespeichert, öffnet die Kasse **Bestellungen**. Wer auf dem Kassen-Tablet kurz zur Theke oder Küche wechselt und zurück auf Bestellungen geht, landet nach einem Neuladen wieder dort.

## Einrichtung durch den Inhaber

Voraussetzung: Die beiden Migrationen oben sind in der Datenbank eingespielt (Plattform, Release-Runbook `docs/security/DEV-002-RELEASE-RUNBOOK.md`).

1. **E-Mail-Adresse anlegen.** Cloudflare-Dashboard → Zone `koefteman.de` → **Compute → Email Service → Email Routing → Routing rules** → **Create address**: benutzerdefinierte Adresse `kasse@koefteman.example`, Aktion „Send to an email“, Ziel das Postfach des Inhabers (dasselbe Ziel wie bei `kueche@koefteman.example` und `fahrer@koefteman.example`). So kommen die Anmeldecodes und die Einladung für die Kasse beim Inhaber an.
2. **Zugang zum Admin freigeben.** Cloudflare-Dashboard → **Zero Trust → Access → Applications** → Application für `admin.koefteman.example` → Policy **„Nur Inhaber“** bearbeiten → bei „Include“ unter „Emails“ `kasse@koefteman.example` ergänzen → speichern. Ohne diesen Schritt kommt das Tablet nicht über die Cloudflare-Anmeldeseite hinaus.
3. **Einladen.** Im Admin als Inhaber oder Admin → **System → Team** → **Einladen**: E-Mail `kasse@koefteman.example`, Rolle **Kasse** → **Einladung senden**. Die Einladung kommt im Postfach des Inhabers an (Weiterleitung aus Schritt 1). Den Link auf dem Kassen-Tablet öffnen, ein Passwort für die Kasse festlegen; danach ist das Tablet als Kasse angemeldet.
4. **Tablet.** Auf dem Kassen-Tablet `admin.koefteman.example` in Safari öffnen (Cloudflare-Code an `kasse@koefteman.example`, kommt beim Inhaber an), als `kasse@koefteman.example` anmelden. Es öffnet sich **Bestellungen**. Für Alarmton und Bondruck gelten dieselben Hinweise wie am Theken-iPad (`docs/THEKE.md`, `docs/KITCHEN_DELIVERY_UX.md`).

Ein bestehendes Mitglied bekommt die Rolle auch nachträglich: **Team** → in der Mitgliedertabelle die Rolle **Kasse** wählen.

## Wo es durchgesetzt wird

- **Postgres:** `orders_member_select`, `orders_member_update` und `order_items_member_select` nehmen `cashier` auf; für die Kasse gelten in `guard_order_role_update` dieselben Regeln wie für Service (Beträge fest, bezahlte Theken-Bestellung nur Inhaber/Admin stornieren). Die neue Policy `customer_credit_entries_cashier_order_select` zeigt nur Einlösungen (`kind = 'redemption'`) einer Bestellung. `tenant_desk_role` (Theke), `cancel_counter_order_v1`, `order_receipt_v1`, `get_order_vat_breakdown_v1`, `acknowledge_payment_alert_v1` und die Alarm-Geräte-RPCs (`kitchen_alert_can_edit_device`, `get_kitchen_alert_settings_v1`, `set_kitchen_alert_device_settings_v1`, `remove_kitchen_alert_device_v1`) nehmen `cashier` in ihre Rollenliste auf. Alle anderen Policies und RPCs nennen ihre Rollen ausdrücklich und lassen die Kasse damit draußen.
- **Admin-Worker:** HelloCash-Belege anstoßen und drucken (`/api/hellocash/receipts/run`, `/api/hellocash/receipts/print`) erlaubt `cashier`; alle Verwaltungs-Endpunkte bleiben Inhaber/Admin.
- **Admin-UI:** `apps/admin/src/roleModel.ts` (Seiten Bestellungen, Theke, Küche; Startseite Bestellungen). Ein Mitarbeiter mit eigenem Konto in der Rolle Kasse bekommt zusätzlich „Mein Personalbogen“ (`docs/PERSONALBOGEN.md`); das Kassen-Tablet `kasse@` hat keinen Personalbogen und zeigt die Seite nie.

API und KI benutzen dieselben Policies und RPCs; ein Zugang mit der Rolle `cashier` hat dort dieselben Rechte wie im Admin.

## Tests

- `supabase/tests/cashier_role/run.sh` (Docker-Postgres ohne Netz, jede Migration in einer eigenen Transaktion wie im Release-Runbook): K-01 Rolle anlegen, einladen und vergeben; K-02 Bestellungen lesen, annehmen, Status, bezahlt, Zahlungsmeldung; K-03 Bon und MwSt. jeder Bestellung, Guthaben-Einlösungen, eigenes Alarm-Gerät; K-04 Theke; K-05 Ablehnungen (Kunden, Zahlungen, Sortiment, Einstellungen, Integrationen, Auswertungen, Team, Löschen, Beträge); K-06 fremder und gesperrter Betrieb.
- `node --test apps/admin/tests/role-model.test.mjs apps/admin/tests/member-invitations.test.mjs apps/admin/tests/receipts.test.mjs` und die Ablehnungen der Verwaltungsseiten in den übrigen Admin-Tests.
