# Kassenbelege aus Bestellungen

Stand: 28.10.2026. Branchenneutraler Kern für Belege einer zertifizierten Kasse (TSE). Die Plattform signiert nichts selbst: Sie entscheidet, wann ein Beleg fällig ist, schickt ihn an die Kasse und speichert, was zurückkommt. Erstes Modul ist HelloCash (`docs/HELLOCASH.md` „Belege“). Nicht zu verwechseln mit `docs/BELEGE.md` (Eingangsbelege, Lieferantenrechnungen).

Migrationen: `supabase/migrations/202610231401_order_receipts.sql`, `supabase/migrations/202610281001_receipt_line_discounts.sql` (`discountCents` je Bestellzeile im Beleg-Auftragskontext). Belegzeilen: `packages/orders/src/receipt.ts`. Modul: `packages/integrations/src/hellocashReceipts.ts`. Läuft auf der Integrations-Outbox (`docs/INTEGRATION_OUTBOX.md`).

## Wann ein Beleg fällig ist

Nur, wenn das Restaurant für den Anbieter **„Belege an HelloCash“** eingeschaltet hat (aus, bis jemand es einschaltet) und die **Plattform-Schranke** den Beleg durchlässt (siehe „Schalter“). Dann gilt für jede Bestellung:

| Bestellung | Beleg |
|---|---|
| Online bezahlt (Stripe, PayPal) | Beleg beim Zahlungseingang, Zahlungsart „Stripe (online)“ bzw. „PayPal (online)“ |
| Bar / Karte (Theke), Live-Betrieb | beim **Annehmen** bzw. sofort bei Theken-Bestellung (`confirmed`) in der Kasse geparkt, beim **Kassieren** mit „Bar“ bzw. „Karte“ abgeschlossen; Belegtext „Theke Nr. …“ / „Telefon-Bestellung Nr. …“, Parkname „Theke Nr. …“ / „Telefon Nr. …“ mit der fortlaufenden Bestellnummer (`docs/THEKE.md`, `docs/ORDER_NUMBERS.md`); Kiosk-Bestellungen (`docs/KIOSK.md`) „Kiosk Nr. …“, erst wenn sie bezahlt sind |
| Bar / Karte, Testmodus | Testbeleg beim Kassieren (geparkte Belege haben in HelloCash keinen Testmodus; Parken wäre ein echter TSE-Vorgang) |
| Bar, bezahlt bevor angenommen | Beleg beim Kassieren, ohne Parken |
| Storniert oder Zahlung erstattet | gebuchter Beleg wird storniert, ein geparkter verworfen; war nichts gebucht, ist nichts zu tun |
| Storniert, bevor ein Beleg fällig war | nichts |

Fällig wird ein Beleg nur im Moment des Ereignisses (Zahlungseingang, Kassieren, Annehmen). Was bezahlt oder angenommen wurde, während die Belege aus waren oder die Schranke zu, bekommt **keinen Beleg, auch nicht nachträglich**: Nach dem Einschalten bekommen nur Bestellungen ab dann einen Beleg. Belege, die es schon gibt, werden weiter bearbeitet (ein geparkter wird kassiert, ein gebuchter storniert).

Ob Testbeleg oder echt und welche Zahlungsart, wird beim Anlegen des Belegs festgehalten. Später den Testmodus umzuschalten ändert vorgemerkte Belege nicht.

Die Bestellung wartet nie auf die Kasse: Der Trigger auf `orders` legt nur den Beleg-Eintrag und den Auftrag an. Geht dabei etwas schief, steht es im Verlauf (`receipt.queue`); die Bestellung wird trotzdem gespeichert.

## Genau einmal

Eine Kasse ohne Idempotenzschlüssel bucht dieselbe Anfrage zweimal als zwei signierte Belege. Deshalb:

- Je Bestellung, Anbieter und Art (`sale`, `cancellation`) gibt es **genau einen** Eintrag in `order_receipts` (eindeutig). Seine Aufträge sind nicht wiederholbar (`retry_safe = false`).
- Bevor eine buchende Anfrage rausgeht, wird der Eintrag `sending` (mit Anfrage und Zeit). Antwortet die Kasse nicht eindeutig (Zeitüberschreitung, Ausfall, unlesbare Antwort), wird er `unknown` und **nie blind wiederholt**: Der nächste Lauf sucht ihn in der Kasse (nach 2, 10 und 30 Minuten). Bei HelloCash: Belege dieser Tage mit genau diesem Betrag, im Belegtext die Bestellnummer („Online-Bestellung Nr. 47“; Theke/Telefon „Theke Nr. 48213“ / „Telefon-Bestellung Nr. 48214“); ein geparkter Beleg nach seinem Namen („Online Nr. 47“; Theke/Telefon „Theke Nr. 48213“ / „Telefon Nr. 48214“).
- Wird er nicht gefunden, entscheidet ein Mensch nach einem Blick in die Kasse: **Erneut buchen** (es gibt dort keinen) oder **Erledigt** (von Hand erledigt). Bricht ein Lauf mitten in der Anfrage ab, bleibt der Eintrag `sending` und zählt genauso als „zu prüfen“.
- Wiederholbar ist nur, was die Kasse selbst gegen Doppeln schützt: Kassieren eines geparkten Belegs (ein zweites Kassieren antwortet 409), Verwerfen, und ein Storno, nachdem am Beleg geprüft wurde, dass er noch nicht storniert ist.
- Ein geparkter Beleg, der nicht kassiert werden kann, bleibt geparkt und wird nie durch einen zweiten Beleg ersetzt.
- Ein unklares Kassieren wird nur einem Beleg mit unserem Betrag **und** derselben Aufteilung je Steuersatz zugeordnet (ein Kassieren trägt keinen Belegtext); sonst entscheidet ein Mensch.
- Wird eine **andere HelloCash-Firma** verbunden, geht kein Beleg der bisherigen Firma an die neue: Nie gebuchte Belege werden geschlossen (`skipped`, `company_changed`, nie nachgebucht); geparkte, unklare und gebuchte, nicht stornierte Belege (und ihr offener Storno) stehen mit `company_changed` als „zu prüfen“ und werden in der bisherigen Firma von Hand erledigt. Dauerhaft schützt die Firma, die am Beleg steht (`company_id`, gesetzt, sobald die erste Anfrage rausgeht; ein Storno übernimmt die seines Belegs): Ein Beleg einer anderen Firma wird nie gesucht, gebucht, kassiert oder storniert, auch nicht nach „Geprüft“; „Erneut suchen“ und „Erneut buchen“ gibt es für ihn nicht. Trifft eine Antwort der bisherigen Firma erst nach dem Wechsel ein, behält der Beleg `company_changed` und bleibt „zu prüfen“ (auch wenn er dadurch wieder `pending` ist).

## Belegzeilen

Alle Beträge brutto in Cent zum Satz beim Bestellen. Die Zeilen ergeben den Bestellwert und je Satz genau die MwSt.-Aufteilung, die der Kunde gesehen hat (`docs/MWST_AUSWEIS.md`); sonst wird nichts gebucht.

| Position | Zeile(n) |
|---|---|
| Produkt | eine Zeile zum Produktpreis (ohne Optionsaufpreise), Satz des Produkts |
| Option | eigene Zeile zum Aufpreis und Satz der Option (verknüpftes Produkt). Kostenlose Optionen (Aufpreis 0 €, z. B. vorausgewählte Standardzutaten) bekommen keine Zeile, damit der Beleg keine 0,00-Zeilen für nicht gewählte Optionen zeigt (Kapitänswort 11.11.2026). Ein Abschlag wird als 0-€-Zeile gezeigt und als Rabatt von der Zeile abgezogen, zu der er gehört (gleicher Satz nötig) |
| Menü (Kapitänsentscheidung M1) | Kopfzeile „Köfte Menü“ zu 0,00 € (was vom Menüpreis nach den Anteilen übrig bleibt, normalerweise 0), darunter jedes gewählte Produkt zu seinem Anteil am Menüpreis (`included_cents`, Einzelverkaufspreismethode, `docs/MENUES.md`) plus Slot-Aufpreis und mit eigenem Satz, danach seine Optionen |
| Treueprämie | Produktzeile zu 0 € mit „(Prämie)“ im Namen, bezahlte Optionen normal |
| Liefergebühr | eine Zeile je Satz („Liefergebühr (7 %)“, „Liefergebühr (19 %)“), aufgeteilt wie in der MwSt.-Aufteilung: im Verhältnis der Bruttobeträge der Ware nach Rabatten, größter Rest, bei Gleichstand der höhere Satz; ohne Warenbetrag (nur Prämien, alles mit Guthaben bezahlt): alles zum höchsten Satz. Ein Lieferrabatt (Gratis-Lieferung, Guthaben) wird genauso aufgeteilt und als Rabatt der Zeile abgezogen |
| Pfand (`docs/PFAND.md`) | nach der Bestellzeile eine Zeile „Pfand“ zum Pfand je Stück (`order_items.deposit_cents`), mit deren Menge, zu 19 %, ohne Artikel (freie Position wie die Liefergebühr). Nie rabattiert und nicht Teil der Aufteilung der Liefergebühr |
| Rabatte (Aktion, Gutschein-Code, Guthaben) | keine eigene Zeile, sondern Preisnachlass auf den Zeilen (`docs/AKTIONEN_COUPONS.md`, `docs/GUTHABEN_PUNKTE.md`). Der Anteil einer Bestellzeile (`order_items.discount_cents`) wird wie in der MwSt.-Aufteilung (`cart_vat_breakdown`) auf ihre Sätze verteilt (im Verhältnis der Bruttobeträge je Satz, größter Rest, bei Gleichstand der höhere Satz), innerhalb eines Satzes auf dessen Belegzeilen (im Verhältnis ihrer Beträge, bei Gleichstand die frühere), und als Rabatt der Zeile gebucht (HelloCash: `discount_unit` `absolute`, `discount_value`). Ein Gratis-Artikel aus einer Aktion steht zu seinem Preis mit Rabatt auf 0 €. Verschenktes Guthaben ist so ein Preisnachlass bei der Einlösung; gekaufte Wertgutscheine gibt es nicht |

Beispiel (Köfte Menü 11,50 € mit Käse +1,00 € und Liefergebühr 2,50 €): Köfte Menü 0,00 (7 %), Köfte Classic 6,39 (7 %), Käse 1,00 (7 %), Pommes 2,98 (7 %), Cola 2,13 (19 %), Liefergebühr (7 %) 2,07, Liefergebühr (19 %) 0,43. Summe 15,00 €.

Dieselbe Bestellung mit 20 % Gutschein auf das Menü (2,50 €: 0,43 € zu 19 %, 2,07 € zu 7 %): Köfte Menü 0,00, Köfte Classic 6,39 − 1,28, Käse 1,00 − 0,20, Pommes 2,98 − 0,59, Cola 2,13 − 0,43, Liefergebühr (7 %) 2,07, Liefergebühr (19 %) 0,43. Summe 12,50 €, so viel wie bezahlt; je Satz 10,37 € (7 %) und 2,13 € (19 %) wie in der MwSt.-Aufteilung.

Abgelehnt mit Begründung (Beleg „nicht gebucht“): ein Satz fehlt (Bestellung von vor der MwSt.-Anzeige), Zeilen oder MwSt. passen nicht zur Bestellung (auch Rabatte, die sich nicht auf Zeilen und Liefergebühr verteilen lassen, und eine rabattierte Bestellung ohne MwSt.-Aufteilung), Abschlag mit anderem Satz.

## Schalter

| Schalter | Wo | Standard | Wirkung |
|---|---|---|---|
| „Belege an HelloCash“ | Admin → Integrationen → HelloCash → Belege (Inhaber, Admin; `set_order_receipts_enabled_v1`, auditiert) | aus | ob Belege fällig werden. Ausschalten verhindert nur neue Belege; vorgemerkte werden weiter kassiert, gebuchte weiter storniert |
| Testmodus | HelloCash → Verbindung | an | Testbelege (`test_mode`) oder echte |
| Plattform-Schranke | Datenbank, `platform_receipt_settings` (Betreiber; `set_platform_receipt_gate_v1`, nur Service-Rolle oder SQL, auditiert in `platform_audit_events`) | `off` | `test`: nur Testbelege entstehen; `live`: auch echte; `off`: keine. Was die Schranke nicht durchlässt, wird gar nicht erst angelegt und später nie nachgebucht |
| `HELLOCASH_RECEIPTS` | Secret des Admin-Workers (Betreiber) | aus | zweite Sicherung: `test`: nur Testbelege werden gebucht; `live`: auch echte; sonst keine. Ein fälliger Beleg, für den noch nichts an die Kasse ging und den der Worker nicht buchen darf, wird **übersprungen** (`skipped`, Grund `receipts_off` bzw. `live_receipts_off`) und nie nachgebucht, auch wenn das Secret danach geöffnet wird. Schon Begonnenes (ein geparkter Beleg, der Storno eines gebuchten) wartet, bis das Secret es wieder erlaubt |

Live erst, wenn die TSE in HelloCash aktiv ist und die Steuerberatung zugestimmt hat (Menü-Aufteilung, Liefergebühr, Barzahlung). Bis dahin: Schranke und `HELLOCASH_RECEIPTS` auf `test`, Testmodus an. Beide auf denselben Wert setzen; der Admin zeigt den strengeren. Belege gibt es nur für Bestellungen ab dem Moment, in dem **beide** offen sind: Steht die Schranke schon auf `live`, das Secret aber noch auf `test` oder fehlt es, werden die Live-Belege dieser Zeit übersprungen, nicht nachgebucht.

```
-- SQL-Editor (Betreiber), Wert: test (später live)
select public.set_platform_receipt_gate_v1('test', 'sql', '<Name>');
```

```
cd apps/admin && npx wrangler secret put HELLOCASH_RECEIPTS   # Wert: test (später live)
```

Gebucht wird im regelmäßigen Durchlauf (alle 5 Minuten, braucht `INTEGRATION_SYNC_ENABLED`, `docs/HELLOCASH.md` „Betrieb“) und sofort nach Annehmen, Bar-/Kartenzahlung bestätigen und Stornieren im Admin (`POST /api/hellocash/receipts/run`: nur Beleg-Aufträge dieses Restaurants, nie Artikel-Übertragungen; wer den Sofortlauf und den Bondruck aufrufen darf: `docs/HELLOCASH.md` „Für API und KI“).

## Wo der Beleg erscheint

- **Bestätigungsseite** nach der Online-Zahlung: „DEIN BELEG“ mit Nummer, QR-Code und Link zum digitalen Beleg (13 Wochen gültig), „Testbeleg“ im Testmodus; solange er gebucht wird „wird erstellt und erscheint hier in ein paar Minuten“ (die Seite schaut sechs Minuten lang alle 10 Sekunden nach; gebucht wird im Durchlauf alle 5 Minuten).
- **Admin, Bestelldetail** (Inhaber, Admin, Personal, Kasse; Fahrer bei Lieferungen; Küche bei Abholung/Theke): Status, Nummer, QR-Code und Link zum Vorzeigen bei der Übergabe (ein QR-Code auf dem Bildschirm ist ein zulässiger elektronischer Beleg), TSE-Daten aufklappbar. Nach einem Storno kein QR-Code mehr.
- **Admin, Übersicht → Jetzt zu tun**: „HelloCash prüfen“ mit „1 Beleg nicht gebucht“ bzw. „1 Beleg zu prüfen“ (unklar oder gebucht mit Hinweis).
- **HelloCash → Belege**: die letzten Belege mit Status und Grund, „Zu prüfen“, und die Entscheidungen.

## Entscheidungen (Inhaber, Admin)

`resolve_order_receipt_v1(p_tenant_id, p_receipt_id, p_action, p_source)`, auditiert (`integration.receipt_resolved`), nie während ein Auftrag des Belegs läuft:

| Aktion | wann | Wirkung |
|---|---|---|
| `reconcile` „Erneut suchen“ | unklar | sucht noch einmal in der Kasse |
| `reissue` „Erneut buchen“ | unklar oder nicht gebucht | nur nach Prüfung in der Kasse: bucht neu. Nicht für Verkäufe stornierter Bestellungen |
| `dismiss` „Erledigt“ | offen, geparkt, unklar, nicht gebucht | von Hand an der Kasse erledigt; offener Auftrag wird geschlossen |
| `acknowledge` „Geprüft“ | gebucht mit Hinweis | Hinweis (z. B. anderer Betrag gebucht, doppelt gefunden) als geprüft markieren |

`retry_failed_order_receipts_v1(p_tenant_id, p_provider, p_source)` bucht alle „nicht gebucht“ erneut, z. B. sobald die TSE aktiv ist (Verkäufe stornierter Bestellungen werden geschlossen).

## Für API und KI

| RPC | Wer | Inhalt |
|---|---|---|
| `order_receipt_v1(p_tenant_id, p_order_id)` | Inhaber, Admin, Personal, Kasse; Fahrer für Lieferungen; Küche für Abholung/Theke | `{enabled, receipts: [{kind, status, testMode, externalNumber, receiptUrl, receiptQr, signature, grossCents, errorMessage, …}]}` |
| `set_order_receipts_enabled_v1`, `resolve_order_receipt_v1`, `retry_failed_order_receipts_v1` | Inhaber, Admin | siehe oben |
| `get_public_order_confirmation_v1` | Gast mit Bestell-Token | zusätzlich `receipt`: `{status: 'issued', number, url, qr, testMode}`, `{status: 'pending'}` oder `null` |
| `order_receipt_job_context_v1`, `record_order_receipt_v1` | nur Service-Rolle (Admin-Worker) | Auftrag lesen, Schritt mit Vergleich des Status speichern |
| `get_platform_receipt_gate_v1`, `set_platform_receipt_gate_v1` | nur Service-Rolle (Betreiber, Admin-Worker liest) | Plattform-Schranke lesen und setzen |

Lesen: `order_receipts` (Inhaber, Admin, RLS). Geschrieben wird nur über die RPCs. Gespeichert werden Nummer, ID, Link, QR-Code, TSE-Daten (`signature`), Beträge je Satz und die gesendeten Zeilen; nie ein Token oder eine Antwort der Kasse im Ganzen.

## Tests

- SQL (Docker, ohne Netz): `supabase/tests/order_receipts/run.sh` (Fälligkeit, Plattform-Schranke ohne Nachbuchen, genau ein Beleg, Rechte, Entscheidungen, Alarm, Bestätigungsseite, nur Beleg-Aufträge beim Sofort-Lauf, Token speichern behält den Schalter).
- `node --test packages/orders/tests/receipt.test.mjs packages/integrations/tests/hellocash-receipts.test.mjs packages/integrations/tests/hellocash-client.test.mjs apps/admin/tests/receipts.test.mjs apps/ordering/tests/payment-return.test.mjs` (Zeilen, Ablauf mit gemockter Kasse, Worker, Anzeige).

## Offen (Steuerberatung, Testmodus)

- Steuerberatung: Menü-Aufteilung nach Einzelverkaufspreisen und Ausweis wie oben, Liefergebühr als Nebenleistung, Barzahlung parken/kassieren, Ayran 7 %.
- Im HelloCash-Testmodus prüfen: `price` ist brutto (sonst meldet der Admin „anderer Betrag gebucht“), 0-€-Kopfzeile auf Bon und DSFinV-K, ob `GET /invoices` Testbelege zeigt, wenn die Kasse selbst im Live-Modus ist (sonst findet die Suche unklare Testbelege nicht und ein Mensch entscheidet).
