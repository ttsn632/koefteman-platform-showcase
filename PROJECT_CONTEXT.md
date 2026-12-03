# PROJECT_CONTEXT

## Zweck dieser Datei

Diese Datei ist die zentrale Übergabe für die Weiterentwicklung von `ttsn632/koefteman-platform` in einem neuen ChatGPT-Account oder einer neuen Entwickler-Session.

Bitte zuerst diese Datei lesen und danach das Repository prüfen, bevor Architektur oder Implementierung geändert werden.

---

## Projektziel

`koefteman-platform` wird als neue, saubere Multi-Tenant-Gastronomieplattform von Grund auf aufgebaut.

Die alte Anwendung `ttsn63/koefteman-app` dient nur als Funktions- und Ideenreferenz. Sie soll nicht wholesale kopiert werden.

Die Plattform soll langfristig mehrere Gastronomiebetriebe bedienen, z. B.:

- Köfteman
- Restaurant Roma
- Gasthaus
- weitere Mandanten

Jeder Mandant soll eigene Produkte, Kategorien, Bestellungen, Kunden, Mitarbeiter, Website-Daten und Integrationen besitzen.

---

## Technische Zielarchitektur

### Backend / Daten

- Supabase
- PostgreSQL
- Supabase Auth
- Supabase Storage
- Supabase Realtime
- Row Level Security

### Frontend / Hosting

- React / TypeScript
- Cloudflare Workers für Deployment

### Kommunikation

- Resend für E-Mail
- SMS über Provider-Abstraktion, konkreter Anbieter später

### Payment

- Stripe
- PayPal
- Barzahlung

### POS / Buchhaltung

- HelloCash über Adapter
- Lexware Office über Adapter

### AI

- AI-/Butler-Funktionen später ergänzen
- AI darf nicht Kernlogik oder Datenintegrität ersetzen

---

## Architekturprinzipien

1. Multi-Tenant ab Tag 1.
2. Jede mandantenbezogene Tabelle verwendet `tenant_id`.
3. Eine zentrale Backend- und Business-Logik.
4. Mandanten-Websites werden individuell programmiert.
5. Kein Website-Builder und kein Theme-Builder.
6. Die Websites konsumieren dieselben Produkt-, Bestell- und Backend-Daten.
7. Externe Dienste wie HelloCash, Lexware, Stripe usw. über klar getrennte Adapter anbinden.
8. GitHub ist Source of Truth.
9. Secrets niemals ins Repository committen.
10. Öffentliche Bestellungen nicht per ungeschütztem `anon INSERT` erzeugen; dafür später sichere RPC-/Edge-Function-Logik verwenden.

---

## Produktprinzipien (verbindlich)

1. Die Plattform ist ein Multi-Tenant-SaaS zum Verkauf. Köfteman ist Tenant #1. Tenant-spezifische Werte sind Tenant-Daten und werden niemals hardcodiert.
2. Jede Funktion muss durch eine KI bedienbar sein – über eine autorisierte, tenant-gebundene und auditierte Schnittstelle –, sofern die DSGVO dem nicht entgegensteht.
3. Jede Admin-Aufgabe muss zusätzlich ohne KI im Tenant-Adminbereich einstellbar sein.
4. Ein Superadmin kann die Einstellungen eines Tenants bedienen, wenn der Tenant ein Ticket erstellt (spätere Phase; auditiert und auf das Ticket beschränkt).
5. Neue oder geänderte admin-relevante Features müssen diese Prinzipien als Abnahmekriterien erfüllen.

---

## Geplante Repo-Struktur

```text
apps/
  admin/
  ordering/
  kitchen/
  delivery/
  websites/
    koefteman/
    restaurant-roma/
    gasthaus/

packages/
  ui/
  database/
  auth/
  products/
  orders/
  payments/
  notifications/
  integrations/

supabase/
  migrations/
  seed/

docs/
```

---

## Aktueller Stand

### Bereits vorhandene wichtige Dateien

- `README.md`
- `docs/ARCHITECTURE.md`
- `docs/DEVELOPMENT.md`
- `.gitignore`
- `supabase/migrations/202609110001_initial_schema.sql`
- `supabase/migrations/202609110002_product_catalog_hellocash.sql`
- `supabase/seed/koefteman_catalog.sql`
- `apps/admin/package.json`
- `apps/admin/src/App.tsx`
- `apps/admin/src/main.tsx`
- `apps/admin/src/styles.css`
- `apps/admin/src/ProductCatalog.tsx`
- `apps/admin/src/ProductOptions.tsx`
- `packages/database/src/index.ts`

---

## Supabase-Status

Wichtig: Supabase ist im Code vorbereitet, aber noch nicht mit einem echten produktiven Supabase-Projekt verbunden.

Bereits vorhanden:

- Supabase Client Wrapper in `packages/database/src/index.ts`
- SQL-Migrationen
- RLS-Grundstruktur
- Tabellenmodell
- Seed-Datei für Köfteman

Noch zu erledigen:

1. Neues Supabase-Projekt anlegen.
2. Projekt-URL und Anon Key als Environment Variables hinterlegen.
3. Migrationen ausführen.
4. Köfteman-Tenant anlegen.
5. Seed mit echter `tenant_id` ausführen.
6. Admin-App gegen echte Supabase-Daten testen.
7. Später Cloudflare Workers mit denselben Public Environment Variables verbinden.

Secrets niemals in GitHub committen.

---

## Initiales Datenbankschema

Migration:

`supabase/migrations/202609110001_initial_schema.sql`

Enthält u. a.:

### Enums

- `user_role`
  - owner
  - admin
  - staff
  - cashier
  - kitchen
  - driver
- `order_status`
  - new
  - confirmed
  - in_preparation
  - ready
  - picked_up
  - delivered
  - cancelled
- `payment_status`
  - pending
  - authorized
  - paid
  - failed
  - refunded
- `payment_method`
  - cash
  - stripe
  - paypal

### Tabellen

- `tenants`
- `tenant_users`
- `categories`
- `products`
- `product_options`
- `customers`
- `customer_addresses`
- `orders`
- `order_items`
- `payments`

Zusätzlich:

- Indizes
- RLS
- `public.is_tenant_member(target_tenant_id uuid)`
- Public Read Policies für aktive Store-Daten

Später noch ergänzen:

- Audit-Log
- Order Events
- Lieferlogik
- Öffnungszeiten
- Gutscheine
- Steuerlogik
- robustere Rollenrechte
- Integrations- und Sync-Historie

---

## Produkt- und HelloCash-Erweiterung

Migration:

`supabase/migrations/202609110002_product_catalog_hellocash.sql`

Vorgesehene Produktfelder:

- SKU / Artikelnummer
- EAN
- Einheit
- Netto-Einkaufspreis
- Netto-/Brutto-Verkaufspreis
- Steuersatz
- Bestand
- Mindestbestand
- Lagerverwaltung
- Negativbestand erlauben
- Quick Edit
- Bild-Alttext

Weitere Funktionen:

- verschachtelte Kategorien via `parent_id`
- Produkt-Optionsgruppen
- min/max Auswahl
- Pflichtoptionen
- Sortierung
- Optionswerte mit Preisaufschlägen
- `product_external_mappings`
- Sync-Status / Fehler / Zeitstempel
- `updated_at` Trigger

HelloCash soll über eine Mapping-/Adapter-Schicht angebunden werden.

Keine Annahme treffen, dass die öffentliche HelloCash-Dokumentation die exakte aktuelle CSV-Spaltenstruktur wiedergibt. Für CSV-Import später die aktuelle HelloCash-Vorlage aus dem Account verwenden.

---

## Admin-App

### `apps/admin/src/App.tsx`

Aktuell vorgesehen/implementiert:

- Supabase Magic-Link Login
- aktuellen User laden
- Tenant-Mitgliedschaft laden
- Tenant-Namen anzeigen
- Navigation zwischen Übersicht und Produkten
- `ProductCatalog` rendern
- Sign-out
- Fehlerhinweis, falls User keinem Tenant zugeordnet ist

Möglicher technischer Punkt:

Die Query mit `tenant_users.select('tenant_id, tenants(name)')` kann mit manuellen TypeScript-Typen kollidieren. Falls nötig:

1. nur `tenant_id` laden
2. Tenant separat abfragen

Langfristig echte generierte Supabase-Typen verwenden.

---

## Produktverwaltung

### `apps/admin/src/ProductCatalog.tsx`

Aktuelle Funktionen:

- Kategorien anzeigen
- Produkte anzeigen
- nach Kategorie filtern
- Suche nach Produktname, SKU, EAN
- Produkt anlegen
- Produkt bearbeiten
- Produkt löschen
- Kategorie anlegen
- Parent-Kategorie wählen
- Verfügbarkeit schalten
- Bruttopreis
- Steuersatz
- Nettopreis berechnen
- SKU
- EAN
- Einheit
- Netto-Einkaufspreis
- Bestand
- Mindestbestand
- Lagerverwaltung
- Negativbestand erlauben
- Online-Verfügbarkeit
- Produktfotos, Produktvideos und Mediathek (`docs/PRODUKTFOTOS.md`, `docs/PRODUKTVIDEOS.md`); Bild-URL als Rückfall
- Bild-Alttext
- Responsive Tabelle
- Modale Formulare
- Extras/Optionen pro Produkt

Hinweis:

Der Code verwendet aktuell teilweise `supabase as any`. Später durch saubere generierte Supabase-Typen ersetzen.

---

## Produktoptionen

### `apps/admin/src/ProductOptions.tsx`

Aktuelle Funktionen:

- Optionsgruppen laden
- Optionsgruppe erstellen
- Name
- Pflichtfeld
- Minimum-Auswahl
- Maximum-Auswahl
- Sortierung
- Gruppe einem Produkt zuordnen
- Optionswerte hinzufügen
- Preisaufschlag
- Aktiv/Inaktiv
- Gruppe löschen

Beispiele:

- Sauce wählen: Pflicht, min 1, max 1
- Extras: optional, min 0, max 3

Technischer Check:

Falls `React.FormEvent` verwendet wird, sauber auf `type FormEvent` aus React umstellen.

Außerdem prüfen, ob für die Options-UI noch fehlende CSS-Klassen ergänzt werden müssen.

---

## Köfteman Seed

Datei:

`supabase/seed/koefteman_catalog.sql`

Beispiel-Kategorien:

- Köfte
- Tellergerichte
- Falafel
- Snacks
- Getränke

Beispiel-Produkte:

- Köfte im Brot — 7,50 €
- Köfte im Brot Menü — 11,50 €
- Köfte Teller — 13,50 €
- Spießbratenbrötchen — 8,50 €
- Falafel im Brot — 6,50 €
- Falafel Teller — 10,50 €
- Pommes — 3,50 €
- Cola 0,33 l — 2,50 €

Steuerannahmen im Seed:

- Speisen 7 %
- Getränke 19 %

Beispiel-Optionen:

Sauce:

- Knoblauch +0 €
- Scharf +0 €
- Kräuter +0 €

Extras:

- Käse +1,00 €
- Extra Fleisch +3,00 €
- Jalapeños +0,50 €

Wichtig:

Die Seed-Datei enthält `:tenant_id` Platzhalter. Vor Ausführung durch die echte Köfteman-Tenant-UUID ersetzen.

Seed und `ON CONFLICT` Verhalten vor produktiver Nutzung testen.

---

## Nächster Entwicklungsschritt

### Zuerst: echte Supabase-Anbindung

Nicht direkt mit dem öffentlichen Bestellbereich weitermachen, bevor eine echte Datenbankverbindung steht.

Reihenfolge:

1. Neues Supabase-Projekt für diese Plattform anlegen.
2. Region möglichst EU wählen.
3. Free Plan ist für MVP ausreichend.
4. Supabase Project URL und Public Anon Key lokal als ENV setzen.
5. SQL-Migrationen ausführen.
6. Ersten Tenant `Köfteman` anlegen.
7. Admin-User dem Tenant als `owner` zuordnen.
8. Köfteman Seed einspielen.
9. Admin-App gegen echte Daten testen.
10. Erst danach `apps/ordering/` bauen.

---

## Danach: Public Ordering MVP

Geplanter Scope für `apps/ordering/`:

1. Kategorien laden
2. Produkte laden
3. Produktdetail / Modal
4. Optionsgruppen laden
5. Required / Min / Max validieren
6. Preisaufschläge berechnen
7. Warenkorb
8. identische Produkt-/Optionskombinationen zusammenfassen
9. Menge erhöhen/verringern
10. Position entfernen
11. Zwischensumme / Gesamtsumme
12. mobile UI

Noch kein ungeschützter direkter Order-Insert per anon User.

Checkout / Order Creation später über sichere Server-/RPC-/Edge-Function-Logik.

---

## Spätere Module

Nach Ordering MVP:

- Checkout
- Order Creation
- Admin Bestellmanagement
- Kitchen Display
- Delivery App
- Realtime Status
- E-Mail
- SMS
- Stripe
- PayPal
- HelloCash Sync
- Lexware Office Sync
- Gutscheine
- Öffnungszeiten
- Liefergebiete
- Reporting
- AI-/Butler-Funktionen

---

## Arbeitsweise für neue ChatGPT-/Entwickler-Session

Bitte folgende Regeln beachten:

1. Erst Repository und diese Datei lesen.
2. Keine große Neuarchitektur starten, solange die vorhandene Struktur funktioniert.
3. Kleine, nachvollziehbare Commits.
4. Keine Secrets committen.
5. Keine umfangreichen Teile aus `koefteman-app` blind kopieren.
6. Wenn Altrepo untersucht wird, nur Funktionalität/UX als Referenz übernehmen.
7. Multi-Tenant-Konzept immer erhalten.
8. RLS und Tenant-Isolation nicht umgehen.
9. Änderungen möglichst direkt implementieren statt nur theoretisch beschreiben.
10. Nach jeder größeren Änderung kurz dokumentieren, was geändert wurde und was als Nächstes kommt.

---

## Prompt für den neuen Chat

Folgenden Prompt kann der Nutzer im neuen ChatGPT-Account verwenden:

> Öffne mein GitHub-Repository `ttsn632/koefteman-platform` und lies zuerst `PROJECT_CONTEXT.md`, `docs/ARCHITECTURE.md` und die vorhandenen Supabase-Migrationen. Das Repository ist die Source of Truth. Prüfe anschließend den aktuellen Codezustand und führe die Entwicklung ab dem in `PROJECT_CONTEXT.md` beschriebenen nächsten Schritt weiter. Ändere die Architektur nicht ohne guten Grund. Multi-Tenant, Supabase/Postgres, Cloudflare Workers und die Adapterstruktur für HelloCash/Lexware/Payments sollen erhalten bleiben.

---

## Sicherheit

- Keine Supabase Service Role Keys committen.
- Keine privaten API Keys committen.
- Keine `.env` Dateien committen.
- Nur `.env.example` ohne echte Secrets verwenden.
- Falls im alten Repository echte Secrets gefunden werden, nicht anzeigen oder übernehmen; stattdessen rotieren.

---

## Aktuelle Priorität

**Supabase real anbinden und Köfteman als ersten echten Tenant lauffähig machen.**

Danach:

**öffentlichen Bestellbereich mit Produktoptionen und Warenkorb bauen.**


---

## Roadmap-Erweiterung 2026-09-30: KÖFTEMAN AI Office, RAG, Warenwirtschaft und autonomer Einkauf

Diese Sektion dokumentiert die gemeinsam festgelegte Produktvision. Sie ist Teil der langfristigen Roadmap und darf in späteren Sessions nicht verloren gehen.

### Zielbild

KÖFTEMAN soll nach dem Live-MVP nicht nur Bestell- und Adminsystem sein, sondern ein tenant-isoliertes AI Office bzw. digitaler Betriebsleiter. Der Betreiber soll große Teile des Restaurantbetriebs per natürlicher Sprache oder Spracheingabe abfragen und bedienen können. Der Agent kombiniert operative Daten, Dokumente, E-Mails, Zahlungen, Kasse, Buchhaltung, Lager und Lieferanten.

### AI Admin Agent

Der Agent soll den Admin grundsätzlich lesen und – abhängig von Rolle und Berechtigung – bedienen können, u. a.:

- Produkte, Preise, Kategorien, Optionen und Verfügbarkeit verwalten
- Bestellungen suchen, erklären und Status ändern
- Küchen- und Lieferprozesse bedienen
- Öffnungszeiten und Lieferregeln ändern
- Kunden- und Bestellhistorien beantworten
- Gutscheine und Aktionen verwalten
- Stripe-/PayPal-Zahlungsstatus erklären
- später HelloCash und Lexware bedienen/abfragen
- Umsatz-, Produkt- und Betriebsfragen beantworten
- E-Mails beantworten bzw. Antworten vorbereiten
- Regeln und Automationen anlegen
- proaktiv auf Probleme, Fristen und Auffälligkeiten hinweisen

Beispiele:
- „Mach Ayran auf 2,50 €.“
- „Falafel heute ausverkauft.“
- „Welche Bestellungen sind noch offen?“
- „Bestellung 184 ist fertig.“
- „Was waren heute die meistverkauften Produkte?“
- „Welche Zahlungen sind fehlgeschlagen?“

Kritische Aktionen (z. B. Refunds, größere Preisänderungen, Bestellungen bei Lieferanten, Löschungen) benötigen konfigurierbare Bestätigung. Jede Agent-Aktion muss auditierbar sein. Der Agent darf niemals mehr Rechte besitzen als der angemeldete Benutzer.

### AI Dashboard

Zentrale Admin-Startseite mit mindestens:

- Heute: Umsatz, Bestellungen, operative Lage
- offene Aufgaben
- neue/wichtige E-Mails und Briefe
- Rechnungen und fällige Zahlungen
- Fristen und Termine
- Lagerwarnungen und prognostizierte Engpässe
- fehlgeschlagene Zahlungen/Integrationsprobleme
- Lieferanten-/Preisauffälligkeiten
- AI-Briefing: wichtigste Punkte und empfohlene nächste Aktionen

Ziel: Der Betreiber soll auf einen Blick sehen, was Aufmerksamkeit benötigt, und anschließend direkt mit dem Agenten handeln können.

### RAG / Unternehmenswissen

Alle relevanten Unternehmensinformationen sollen tenant-isoliert durchsuchbar werden.

Quellen:

- gescannte/fotografierte Briefe
- hochgeladene PDFs/Dokumente
- E-Mails des Tenants
- E-Mail-Anhänge
- Eingangsrechnungen
- Verträge
- Lieferantendokumente
- operative Supabase-Daten
- Stripe / PayPal
- später HelloCash, Lexware, Bank und Kalender

Dokumentenpipeline:

1. Eingang per Upload, Scan/Foto oder E-Mail
2. Original unverändert speichern
3. OCR/Parsing
4. Dokumenttyp klassifizieren
5. strukturierte Daten extrahieren (Absender, Datum, Betrag, Frist, Rechnungsnummer, Aktenzeichen, IBAN usw.)
6. Tenant- und Berechtigungsmetadaten zuordnen
7. sinnvolle Chunks erzeugen
8. Embeddings erzeugen
9. Volltextindex erzeugen
10. Hybrid Retrieval aus strukturierter DB, Volltext und Vektorsuche
11. Antworten mit nachvollziehbaren Quellen liefern

Beispielfragen:
- „Was will das Finanzamt in diesem Brief?“
- „Wann muss ich diese Rechnung bezahlen?“
- „Finde den Vertrag mit Lieferant X.“
- „Was zahlen wir monatlich für Versicherungen?“
- „Welche Rechnungen sind noch offen?“
- „Was hat Lieferant X uns letzten Monat berechnet?“

Neue Dokumente/E-Mails sollen automatisch indexiert werden. Tenant-Isolation und Rollenrechte gelten auch für Retrieval.

### E-Mail- und Rechnungs-Inbox

Der Tenant erhält seine Lieferantenrechnungen per E-Mail. Diese Inbox wird später angebunden. Der Agent soll:

- relevante E-Mails automatisch erkennen
- Rechnungsanhänge extrahieren
- Lieferant und Rechnungspositionen erkennen
- Rechnungen archivieren
- Kosten kategorisieren
- Fristen/Zahlungsziele erkennen
- Rechnungen später an Lexware übergeben
- Bestellung, Lieferung und Rechnung miteinander abgleichen
- Preisänderungen und Mengenabweichungen melden

### Inventory / Warenwirtschaft

Eine Rechnung ist zunächst ein Wareneingangs-/Rechnungsbeleg, nicht der alleinige Beweis für den aktuellen physischen Bestand. Der rechnerische Bestand ergibt sich aus Zugängen, Verkäufen/Verbrauch und Korrekturen.

Beispiel:
Eine Rechnung enthält „30 × Ayran 0,25 l“. Der Agent matched die Lieferantenposition mit dem internen Artikel Ayran und bucht +30 Einheiten als Wareneingang (abhängig von der späteren Freigabe-/Wareneingangslogik).

Benötigte Domänenobjekte:

- inventory_items
- stock_movements
- suppliers
- supplier_products / Lieferantenartikel-Mappings
- purchase_orders
- purchase_order_lines
- goods_receipts
- supplier_invoices
- supplier_invoice_lines
- reorder_rules
- recipes / Stücklisten
- Einkaufspreis-Historie
- Reconciliation Bestellung ↔ Wareneingang ↔ Rechnung

Jede Bestandsänderung soll als nachvollziehbare Bewegung geführt werden, statt nur einen veränderlichen Zähler zu überschreiben.

### HelloCash als POS-Datenquelle

HelloCash soll über die vorhandene Adapterstrategie angebunden werden. Ziel:

- Kassenverkäufe synchronisieren
- Kassen-/Umsatzdaten für den Agenten verfügbar machen
- Lagerabgänge auch bei Verkäufen an der physischen Kasse berücksichtigen
- Online- und POS-Verkäufe gemeinsam auswerten

Damit darf ein Artikel nicht doppelt abgezogen werden. Integrations-IDs, Idempotenz und Sync-Historie sind Pflicht.

### Rezepturen / Stücklisten

Bei zubereiteten Produkten reicht „1 Produkt verkauft = 1 Lagerartikel weniger“ nicht.

Beispiel:
Ein verkaufter Döner/Köfte-Artikel kann definierte Mengen aus Fleisch, Brot, Verpackung und weiteren Zutaten verbrauchen. Rezepturen/Stücklisten bilden diese Beziehung ab und erzeugen theoretische Lagerabgänge.

Optionen/Extras können ebenfalls Rezepturverbrauch beeinflussen.

### Reorder Engine und Einkauf

Pro Artikel sollen u. a. gepflegt werden können:

- Mindestbestand
- Zielbestand
- Standard-Bestellmenge
- bevorzugter Lieferant
- Lieferzeit
- Verpackungseinheit
- Mindestbestellwert des Lieferanten
- optional maximale automatische Bestellsumme

Der Agent kombiniert Bestand mit Verbrauchsgeschwindigkeit und Prognose.

Beispiele:
- „Ayran reicht voraussichtlich nur noch bis morgen.“
- „Heute fehlen voraussichtlich 18 Ayran und 24 Cola.“
- „Bei Lieferant X fehlen noch 22 € bis zum Mindestbestellwert.“

### Automatische Lieferantenbestellungen

Stufenmodell:

1. Agent erkennt niedrigen/prognostizierten Bestand.
2. Agent erzeugt Einkaufsvorschlag.
3. Betreiber bestätigt.
4. Agent versendet Bestellung per hinterlegtem Kanal/API/E-Mail.
5. Später können definierte Standardartikel innerhalb enger Limits im Autopilot nachbestellt werden.
6. Eingehende Rechnung/Wareneingang wird mit der Bestellung abgeglichen.

Zu Beginn keine unbegrenzten autonomen Einkäufe. Autopilot nur mit expliziten Regeln, Betragsgrenzen, Lieferantenfreigabe und Audit Log.

### Preis- und Abweichungserkennung

Der Agent soll u. a. erkennen:

- Einkaufspreis gegenüber letzter Lieferung gestiegen/gefallen
- bestellte Menge ≠ berechnete Menge
- erwarteter Wareneingang ≠ Rechnung
- ungewöhnlicher Verbrauch / Schwund
- theoretischer Bestand passt nicht zu Inventur
- doppelte Rechnung
- bereits bezahlte Rechnung/Mahnung soweit Datenlage dies zuverlässig erlaubt

### Agent-Architektur

Geplante Ebenen:

- Sources: Dokumente, E-Mail, Supabase, Stripe, PayPal, HelloCash, Lexware, später Bank/Kalender
- Ingestion: Parsing/OCR, Klassifikation, Extraktion
- Storage: Originaldatei + strukturierte Metadaten + Text
- Knowledge: PostgreSQL, Volltext und pgvector/Embeddings
- Retrieval: Hybrid-RAG mit Tenant-/RBAC-Filter
- Agent: entscheidet zwischen Retrieval und kontrollierten Tools
- Tools: klar definierte Admin-/Integrationsaktionen statt direktem unkontrolliertem DB-Zugriff
- Approval: Bestätigung für risikoreiche Aktionen
- Audit: Frage, Quellen, Tool-Aufrufe und Änderungen protokollieren
- UI: AI Dashboard + Chat + Dokumenten-Inbox + klassische Adminoberfläche

### Langfristige Automationen

Beispiele:

- tägliches AI-Briefing
- wöchentliche Umsatz-/Kostenanalyse
- Fristen- und Rechnungswarnungen
- Lager-/Engpasswarnungen
- Lieferantenpreisänderungen
- automatische Einkaufsvorschläge
- definierte Autopilot-Nachbestellungen
- operative Warnungen bei ungewöhnlichen Bestell-/Zahlungsmustern

### Sicherheits- und Datenprinzipien für AI

1. Strikte tenant_id-Isolation in Daten, RAG und Tools.
2. RBAC: Agent übernimmt die Rechte des angemeldeten Benutzers.
3. Originaldokumente unverändert aufbewahren; Extraktionen sind abgeleitete Daten.
4. Antworten zu Dokumenten sollen Quellen referenzieren.
5. Unsichere OCR-/Produkt-Matches nicht still als sicher behandeln.
6. Kritische Aktionen benötigen konfigurierbare Bestätigung.
7. Externe Aktionen idempotent gestalten.
8. Vollständiges Audit Log.
9. Secrets niemals in RAG, Prompts oder Repository speichern.
10. AI ersetzt keine deterministische Zahlungs-, Bestands- oder Buchungslogik; AI interpretiert und steuert kontrollierte Tools.

### Roadmap-Einordnung

Vor dem ersten Livegang bleiben Payment-Live-Konfiguration, Security-/RLS-/Checkout-Härtung, finale E2E-Tests, rechtliche Seiten, Produktionsdomain/Secrets und grundlegendes Monitoring priorisiert.

Nach Live hohe Priorität:

1. AI Dashboard / Agent-Grundgerüst und Tool-/Permission-Modell
2. Dokumenten-/E-Mail-Inbox + RAG
3. Lieferanten-/Rechnungsdatenmodell
4. HelloCash-Synchronisation
5. Inventory Ledger / Stock Movements
6. Rechnungsposition → Inventory-Item Matching
7. Rezepturen/Stücklisten
8. Reorder Rules + Prognosen
9. Einkaufsvorschläge mit Freigabe
10. automatische Lieferantenbestellungen innerhalb definierter Limits
11. Lexware-Integration und weitere Backoffice-Automation



---

## Geschäftsmodell-Entscheidung 2026-09-30: Boutique Software Company

### Gründerziel

Das primäre Unternehmensziel ist zunächst **keine klassische VC-getriebene Massen-SaaS-Strategie**.

KÖFTEMAN soll als persönliche, hochautomatisierte **Boutique Software Company** aufgebaut werden, die der Gründer zunächst allein betreibt. Ziel sind wenige, ausgewählte und wirtschaftlich attraktive Gastronomiekunden statt möglichst schneller Maximierung der Tenant-Anzahl.

Investoren sind damit keine Voraussetzung für die aktuelle Strategie. Bootstrapping, Kontrolle und ein für eine Person beherrschbarer Betrieb haben zunächst Vorrang. Eine spätere Änderung dieser Strategie bleibt möglich.

### Angebot

Nicht nur ein günstiges Online-Bestellsystem verkaufen, sondern eine betreute digitale Restaurant-Infrastruktur:

- individuelle Restaurant-Website / Branding
- Online Ordering
- Admin
- Payments
- Kundenkonten
- HelloCash-/POS-Anbindung
- Warenwirtschaft
- Lieferanten und Rechnungen
- Lexware-/Backoffice-Anbindung
- KÖFTEMAN AI Agent
- Dokumenten-/E-Mail-RAG
- Automationen
- persönlicher Service

Der wirtschaftliche Wert soll aus Integration, Automatisierung und reduziertem Verwaltungsaufwand entstehen, nicht aus dem niedrigsten SaaS-Preis.

### Produktprinzip trotz Boutique-Modell

Boutique bedeutet **nicht**, für jeden Kunden eine eigene Softwarebasis zu entwickeln.

- Multi-Tenant-Core bleibt erhalten.
- Gemeinsame Business-Logik und Datenmodelle bleiben erhalten.
- Der überwiegende Teil des Produkts soll für alle Tenants identisch sein.
- Individualisiert werden primär Branding, Website, Konfiguration, Integrationen und bewusst ausgewählte Erweiterungen.
- Kundenindividuelle Forks und schwer wartbare Sonderlösungen vermeiden.
- Jede wiederkehrende manuelle Betreiberaufgabe soll auf Automatisierungspotenzial geprüft werden.

### Wachstumsmodell

Bewusst schrittweise:

1. Köfteman als eigener Referenz-/Pilotbetrieb
2. ca. 3 externe Pilotkunden
3. ca. 10 hochwertige Kunden
4. ca. 25 Kunden
5. ca. 50 Kunden
6. erst danach bewusst entscheiden, ob weitere Skalierung, Teamaufbau oder eine andere Finanzierungsstrategie gewünscht ist

Die Zahlen sind Orientierungsstufen und keine feste Obergrenze.

Zentrales Betriebsziel:

> Eine Person soll viele Restaurant-Tenants zuverlässig betreiben können, ohne dass jeder Tenant zu einem separaten IT-Projekt oder dauerhaften Supportfall wird.

### Pricing-Hypothese

Kein endgültiges Pricing beschlossen. Zu testen ist ein höherpreisiges Boutique-Modell aus:

- einmaligem Setup / Migration / Einrichtung
- monatlicher Plattform- und Betreuungsgebühr
- optionalen Premium-Modulen / Integrationen
- ggf. später transaktionsbezogenen Erlösen

Die bisher diskutierten Preisbereiche sind nur Szenarien und müssen mit echten Pilotkunden validiert werden. Keine Preisannahme als bereits validierte Zahlungsbereitschaft behandeln.

### Platform Agent für den Gründer

Zusätzlich zum tenant-spezifischen Restaurant-Agenten soll langfristig ein interner **Platform Agent / Operator Agent** entstehen.

Restaurant-Agent:
- arbeitet ausschließlich im berechtigten Tenant-Kontext
- beantwortet Betriebsfragen
- bedient freigegebene Restaurantfunktionen

Platform Agent:
- gibt dem Plattformbetreiber einen kontrollierten Überblick über alle Tenants
- erkennt technische und operative Probleme
- priorisiert Support-/Betriebsaufgaben
- kann nach Freigabe definierte Plattformaktionen ausführen

Beispiele für Platform-Agent-Fragen:

- „Welche Tenants haben gerade Probleme?“
- „Welche Integrationen sind fehlerhaft?“
- „Wo hängen HelloCash-Synchronisationen?“
- „Welche Payments sind fehlgeschlagen?“
- „Welche Domains/Zertifikate benötigen Aufmerksamkeit?“
- „Was muss ich heute für meine Kunden erledigen?“

### Platform Operator Dashboard

Das interne Dashboard soll perspektivisch u. a. anzeigen:

- aktive Tenants
- Bestellvolumen / Systemaktivität
- Integrationszustände
- fehlgeschlagene Payment-/Webhook-Prozesse
- Sync-Fehler
- offene Support-/Betriebsaufgaben
- Domain-/Deployment-/Zertifikatsprobleme
- kritische Datenbank-/Worker-Fehler
- Tenant-Onboarding-Status
- AI-generiertes tägliches Operator-Briefing

Der Platform Agent erhält besonders sensible Berechtigungen. Aktionen über Tenant-Grenzen hinweg benötigen strenge RBAC-, Audit- und Approval-Regeln. Tenant-Daten dürfen nicht unkontrolliert vermischt oder als gemeinsamer RAG-Kontext verwendet werden.

### Automatisierung als Voraussetzung für Boutique-Betrieb

Bei jedem neuen Kunden muss geprüft werden:

- Welche Onboarding-Schritte können automatisiert werden?
- Welche Supportfälle wiederholen sich?
- Welche Integrationen können selbstüberwachend werden?
- Welche Fehler kann der Platform Agent diagnostizieren?
- Welche Aktionen können sicher nach Freigabe ausgeführt werden?
- Welche Arbeit darf niemals still/autonom erfolgen?

Ziel ist nicht, Support zu ignorieren, sondern die notwendige manuelle Betreiberzeit pro Tenant niedrig und vorhersehbar zu halten.

### Finanzierung

Die aktuelle Produktstrategie setzt **keine externe Finanzierung voraus**.

Priorität:

1. Produkt live und stabil bekommen
2. Köfteman als Referenzbetrieb betreiben
3. echte externe Pilotkunden gewinnen
4. Zahlungsbereitschaft und Betreuungsaufwand messen
5. wiederkehrende Einnahmen aufbauen
6. erst danach anhand der persönlichen Unternehmensziele entscheiden, ob Bootstrapping beibehalten, Mitarbeiter eingestellt oder externes Kapital aufgenommen wird

VC-Finanzierung ist eine mögliche spätere Option, aber nicht das aktuelle Unternehmensziel.

### Erfolgskriterien für das Boutique-Modell

Nicht nur Anzahl der Kunden messen, sondern insbesondere:

- MRR / ARR
- Deckungsbeitrag pro Tenant
- Setup-Aufwand
- monatliche Betreiber-/Supportzeit pro Tenant
- Churn / Retention
- Anzahl und Art der Supportfälle
- Automatisierungsgrad
- Payment-/Ordering-Zuverlässigkeit
- Integrationsfehler
- AI-Agent-Nutzung und tatsächlich eingesparte Arbeit
- Zeit bis ein neuer Tenant produktiv ist

Das Boutique-Modell ist erfolgreich, wenn eine überschaubare Zahl hochwertiger Kunden einen attraktiven, wiederkehrenden Umsatz erzeugt und der operative Aufwand für den Gründer durch Plattformstandardisierung und Automatisierung beherrschbar bleibt.
