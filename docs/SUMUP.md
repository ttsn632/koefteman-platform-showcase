# SumUp Solo (Cloud API) an der Theke

Stand: 01.11.2026. Multi-Tenant: jeder Betrieb hinterlegt eigene SumUp-Zugangsdaten im Admin. Die Cloud API ist pro Betrieb **aus**, bis der Inhaber sie einschaltet; Speichern der Zugangsdaten oder Koppeln schaltet die Theke nicht um. Secrets liegen nur in Supabase Vault; die Theke spricht den Reader über den Admin-Worker an. Solo Lite unterstützt die Cloud API **nicht** — Fallback bleibt Betrag zeigen und manuell „Karte bezahlt“.

Migration: `supabase/migrations/202611011601_sumup_cloud.sql`.

## Welches Gerät kaufen

**SumUp Solo** (Kartenterminal mit Touchscreen, WLAN/Mobilfunk) — Produktseite DE: [Solo Kartenterminal](https://www.sumup.com/de-de/solo-kartenlesegeraet/).

Nicht kaufen für diesen Flow: **Solo Lite** und **Air** (Bluetooth, nur App-SDK / Payment Switch; laut SumUp Reader Guides ohne Cloud API). Laut SumUp ebenfalls Cloud-API-fähig: SumUp Go — für die Theke ist Solo die vorgesehene Wahl (Pairing-Anleitung und `device.model` der API nennen nur Solo / Virtual Solo). Firmware am Solo mindestens **3.3.39.0**: SumUp verlangt 3.3.24.3 für den Checkout, 3.3.28.0 fürs Abbrechen und 3.3.39.0 für die Statusabfrage, auf die die Theke angewiesen ist.

Vor Hardware: [Virtual Solo](https://virtual-solo.sumup.com/) mit SumUp-Sandbox-Händlerkonto zum Pairing-/Checkout-Test (keine echte Karte, PIN immer genehmigt).

## Einrichtung (Inhaber)

Checkliste, was der Inhaber kaufen und einrichten muss:

- **Kaufen:** SumUp Solo (nicht Solo Lite), am Strom, im WLAN des Ladens. Mobilfunk am Solo schaltet SumUp nur auf Anfrage frei; sind WLAN und Mobilfunk aktiv, nutzt das Solo immer WLAN.
- **SumUp-Konto:** eigenes Händlerkonto mit vollständigen Kontodaten; das Solo läuft auf dieses Konto. **Merchant Code** aus dem SumUp-Profil.
- **API-Zugang:** pro Betrieb ein eigener **Secret API Key** (`me.sumup.com` → Einstellungen → Für Entwickler → Toolkit → API Keys). Laut SumUp reicht ein API-Key, solange kein Zugriff an Dritte delegiert wird; eine OAuth-App (für Plattformen mit vielen Händlern) ist nicht nötig und nicht gebaut.
- **Affiliate Key:** Pflicht für Kartenzahlungen am Gerät (`me.sumup.com` → Einstellungen → Für Entwickler → Toolkit → Affiliate Keys) mit Application identifier, z. B. `de.koefteman.admin`; dieselbe App-ID im Admin eintragen.
- **Worker:** keine neuen Secrets oder Variablen. SumUp-Zugangsdaten liegen pro Betrieb in Supabase Vault; der Admin-Worker nutzt die vorhandenen `VITE_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` und `PAYMENT_MODE`. Die Worker-URL muss öffentlich per HTTPS erreichbar sein (`/api/sumup/webhook`).
- **Migration:** `supabase/migrations/202611011601_sumup_cloud.sql` (nur auf Inhaber-Wort einspielen).

Schritte:

1. Solo bestellen und in Betrieb nehmen (WLAN, Firmware mindestens 3.3.39.0). Am Gerät ausloggen (oberes Menü → Einstellungen → Über → Abmelden), sonst kein API-Pairing.
2. Unter [me.sumup.com](https://me.sumup.com) → Einstellungen → Für Entwickler → Toolkit: **API Key** (Secret) und **Affiliate Key** anlegen. Application identifier z. B. `de.koefteman.admin` (muss zur App-ID im Admin passen). **Merchant Code** aus dem SumUp-Profil notieren.
3. Admin → Integrationen → **SumUp Solo**: Merchant Code, API-Schlüssel, Affiliate Key, App-ID → „Prüfen und speichern“. Schlüssel werden nicht wieder angezeigt. Aktuelle Schlüssel beginnen mit `sup_sk_` (API) bzw. `sup_afk_` (Affiliate); ältere Formate gehen weiter, Leerzeichen am Rand werden entfernt. Bei falschem Format nennt die Meldung das Feld (z. B. „Affiliate Key hat ein ungültiges Format.“), nie den Wert.
4. Am Solo: oberes Menü → Verbindungen → WLAN verbinden → API → Verbinden → Pairing-Code (8–9 Zeichen, 5 Min. gültig) im Admin unter „Solo koppeln“ eintragen. Bei einem Fehler den Vorgang am Solo neu starten.
5. Als letzten Schritt den Schalter „Cloud-API an der Theke nutzen“ einschalten (Standard: aus). Aus = bisheriger manueller Flow (Betrag am Terminal tippen, z. B. Solo Lite, dann „Karte bezahlt“).
6. Theke → Karte: Betrag geht aufs Solo; bei Erfolg bucht die Theke selbst (`create_counter_order_v1` mit `p_mark_paid`, danach HelloCash-Beleg / Auto-Druck wie bisher). Abbruch, Ablehnung oder Timeout erzeugen **keine** Buchung.

Öffentliche HTTPS-`return_url` des Workers (`/api/sumup/webhook`) empfängt das SumUp-Ergebnis (`solo.transaction.updated`); der Worker glaubt dem Webhook erst nach Rückfrage bei SumUp, die Theke pollt zusätzlich den Checkout-Status.

## Theke: Abbruch, Wiederaufnahme, „unklar“

- Pro Karte-Druck ein Idempotenz-Schlüssel. Er wird **vor** der SumUp-Anfrage zusammen mit der Bestellung (Positionen, Name, Hinweis) im `sessionStorage` des Tabs gespeichert (`apps/admin/src/sumupResume.ts`).
- Ansichtswechsel oder Neuladen im selben Tab: die Theke öffnet das Kartenblatt mit derselben Bestellung wieder und fragt den Status ab — laufend → weiter warten; bezahlt und noch nicht gebucht → einmal buchen; abgelehnt/abgebrochen → keine Buchung. Ein zweiter Solo-Checkout startet nicht, solange der gespeicherte läuft, bezahlt ist oder gebucht wird.
- Lief die Buchung schon, als die Theke neu geladen wurde, bucht die Theke **nicht** automatisch nach: Hinweis „in den Bestellungen prüfen“, dann „Manuell: Karte bezahlt“ oder „Schon gebucht · schließen“.
- Konnte der Worker die SumUp-IDs eines Checkouts nicht speichern (Status bei SumUp nicht abfragbar), wird er nach 30 Sekunden **unklar**: Blatt schließbar, Hinweis „am Solo prüfen, ob bezahlt“, Buchung nur manuell. Ein erneutes „Karte“ nimmt denselben Schlüssel wieder auf, statt neu zu belasten.
- Bleibt die Antwort von SumUp beim Start aus (Netzwerkfehler, 5xx, unlesbare Antwort), kann der Checkout trotzdem am Solo angekommen sein: der Worker versucht ihn abzubrechen, lässt ihn aber offen (ohne IDs), die Theke behandelt ihn wie oben als unklar. Nur eine eindeutige Ablehnung durch SumUp gibt einen neuen Schlüssel frei. Bricht die Anfrage der Theke an den Worker selbst ab (Netz weg, Zeitüberschreitung), gilt der Start ebenfalls als unbestätigt: die Theke fragt den Status desselben Schlüssels ab statt „fehlgeschlagen“ zu zeigen; nur ein von SumUp bestätigtes Ergebnis oder „Checkout nicht gefunden“ beendet ihn, sonst wird er nach 2 Minuten unklar.
- Jeder offene Checkout (mit oder ohne IDs) wird spätestens **2 Minuten** nach seinem Start unklar, auch wenn SumUp oder das Solo nicht erreichbar sind (Startzeit im `sessionStorage`, übersteht Neuladen): die Theke wartet nicht weiter, versucht einmal abzubrechen, das Blatt ist schließbar, „Manuell: Karte bezahlt“ ist frei, der Schlüssel bleibt. Aus „unklar“ wird nie automatisch gebucht.
- Solange ein Solo-Schlüssel offen ist, ist die Bestellung eingefroren (keine neuen Positionen, keine Mengenänderung, kein Bar/Telefon; Hinweis „Kartenzahlung offen – erst am Solo prüfen“). Gebucht wird nur, wenn der bei SumUp belastete Betrag dieses Schlüssels zur Bestellung passt; sonst „manuell nachbuchen“. Freigegeben wird der Schlüssel nur durch ein bestätigtes Ergebnis: gebucht, von SumUp abgelehnt/abgebrochen, oder im Zustand „unklar“ per „Nicht bezahlt (am Solo geprüft)“ (bucht nichts, Bestellung wieder bearbeitbar). Kann die Theke den Solo-Status gerade nicht prüfen (Statusabfrage nicht erreichbar oder Cloud API ausgeschaltet), öffnet „Karte“ trotzdem das Solo-Blatt des offenen Schlüssels mit Hinweis „bitte am Solo prüfen“; „Nicht bezahlt (am Solo geprüft)“ und „Manuell: Karte bezahlt“ (nur mit dem Betrag dieses Schlüssels) sind spätestens nach 2 Minuten (unklar) verfügbar, „Nicht bezahlt“ auch nach einer Ablehnung/einem Abbruch, nie solange der Checkout noch laufen kann. Während der Checkout läuft, liegen die Notfall-Aktionen („Manuell: Karte bezahlt“, „Nicht bezahlt (am Solo geprüft)“, „Erneut an Solo“) hinter „Problem am Solo?“; bei Fehler, Abbruch, Timeout, „bezahlt, nicht gebucht“ und „unklar“ stehen sie direkt im Blatt.

## API (Admin-Worker)

| Pfad | Wer | Zweck |
|---|---|---|
| `POST /api/sumup/status` | owner, admin | Verbindungsstatus (ohne Secrets) |
| `POST /api/sumup/connect` | owner, admin | API-Key prüfen, Vault speichern |
| `POST /api/sumup/disconnect` | owner, admin | Secrets löschen |
| `POST /api/sumup/pair` | owner, admin | Pairing-Code → Reader-ID |
| `POST /api/sumup/unpair` | owner, admin | Reader entkoppeln |
| `POST /api/sumup/enabled` | owner, admin | Cloud-API an Theke an/aus |
| `POST /api/sumup/theke-status` | desk | `readerReady` für Theke |
| `POST /api/sumup/checkout` | desk | Checkout starten (`idempotencyKey`, `amountCents`) |
| `POST /api/sumup/checkout/status` | desk | Status inkl. SumUp-Poll; `bound` = SumUp-IDs gespeichert |
| `POST /api/sumup/checkout/cancel` | desk | Terminate; Status cancelled erst nach Bestätigung durch SumUp, sonst bleibt er offen |
| `POST /api/sumup/webhook` | SumUp | `solo.transaction.updated` / return_url |

Desk = owner, admin, staff, cashier (Kasse), kitchen.

**Küchen-Host** (`kueche.koefteman.example`, `docs/KUECHE_SUBDOMAIN.md`; Auftrag des Inhabers vom 27.11.2026): Dort gibt es nur
die vier Theke-Routen `theke-status`, `checkout`, `checkout/status` und `checkout/cancel`, mit denselben Handlern, nur für
eine Küchen-Sitzung mit Rolle Küche im Betrieb der Anfrage und vorher je Anschluss gebremst (`kitchen_sumup_start` 60 in
10 Min., `kitchen_sumup_poll` 1200 in 10 Min.; Migration `supabase/migrations/202611271401_kitchen_sumup_rate_limit.sql`).
Checkouts von dort gehen ohne `return_url` an SumUp; die Theke erfährt das Ergebnis über `checkout/status`. `status`,
`connect`, `disconnect`, `pair`, `unpair`, `enabled` und `webhook` antworten dort 404. Die Theke der Küchen-App nutzt
das Solo, sobald `theke-status` es als bereit meldet (Cloud API eingeschaltet, Solo gekoppelt), sonst bleibt „Karte
bezahlt“ von Hand.

Idempotenz: gleiche `idempotencyKey` pro Betrieb erzeugt keinen zweiten SumUp-Checkout und keine zweite Bestellung (Buchung erst nach `successful`, mit `placingRef` / einmaligem Confirm).

## Mehrere Solos: Kiosk

Seit 30.11.2026 (`docs/KIOSK.md`, Migration `202611301802_kiosk.sql`) kann ein Betrieb weitere Solos haben: je
Selbstbedienungs-Kiosk eines, gekoppelt und zugeordnet nur im Admin (Betrieb → Kiosk → „Solo koppeln“, `POST
/api/kiosk/solo/pair`, Inhaber/Admin; mit denselben SumUp-Zugangsdaten des Betriebs). Gespeichert wird die Reader-ID am
Kiosk (`kiosk_devices.reader_id`), nicht in `tenant_integrations`; das Solo der Theke und sein Schalter „Cloud-API an der
Theke nutzen“ bleiben unverändert, und dasselbe Solo kann nie Theke und Kiosk oder zwei Kiosks zugleich gehören. Die
Kartenzahlung des Kiosks (`/api/kiosk/checkout`, `/status`, `/cancel`, nur Küchen-Host, mit Kiosk-Token) nutzt dieselbe
Zustandsmaschine wie die Theke (`startClaimedCheckout`, `checkoutStatusRow`, `cancelCheckout` in
`apps/admin/src/sumupApi.ts`), immer auf dem Solo, das beim Start am Checkout gespeichert wurde
(`sumup_reader_checkouts.kiosk_id`, ohne Mitarbeiter). Den Betrag bestimmt die Datenbank, nie der Kiosk; die Bestellung
entsteht erst nach SumUps Bestätigung genau dieses Betrags (`kiosk_complete_checkout_v1`).

Eine Kiosk-Bestellung „An der Kasse bezahlen“ oder eine offene Online-Bestellung mit Kartenzahlung, die an der Theke mit
**Karte** bezahlt wird („Karte kassiert“), läuft über das Solo der
**Theke** mit denselben Routen (`/api/sumup/checkout`, `/status`, `/cancel`): gebucht wird sie erst nach SumUps Bestätigung
genau ihres Betrags, und der Checkout wird an die Bestellung gebunden (`sumup_reader_checkouts.order_id`, Migration
`202612010901_kiosk_counter_card_solo.sql`, Regeln in `docs/KIOSK.md`). Telefon-Bestellungen bleiben beim manuellen
„Kartenzahlung bestätigen“.

## Tests ohne Gerät

- Client: `packages/integrations/tests/sumup-client.test.mjs` (gemockte SumUp-API).
- Worker: `apps/admin/tests/sumup.test.mjs` (success, decline, cancel, timeout, duplicate).
- Theke-Wiederaufnahme: `apps/admin/tests/sumup-resume.test.mjs` (Remount, kein zweiter Checkout, einmal buchen, unklar).
- Küchen-Host: `apps/admin/tests/kitchen-host-sumup.test.mjs` (nur die vier Theke-Routen, nur Küche im eigenen Betrieb, Bremse, übrige Routen 404) und `apps/admin/tests/kitchen-host-tabs.test.mjs` (Theke der Küchen-App mit und ohne Solo); SQL der Bremse: `supabase/tests/kitchen_sumup/`.
- SQL: `supabase/tests/sumup/` mit `DOCKER_DEFAULT_PLATFORM=linux/amd64`.

Keine echten SumUp-Konten, Keys oder Zahlungen in CI oder lokalen Suites.
