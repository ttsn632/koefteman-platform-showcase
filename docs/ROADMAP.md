# Köfteman Platform – Entwicklungsplan

Stand: 2026-09-12

## Ziel

Die Plattform wird schrittweise aufgebaut. Oberste Priorität ist zuerst ein vollständig funktionierender Bestellvorgang für den Kunden. KI-Assistent, RAG, Dokumente und E-Mail-Anbindung kommen bewusst später, wenn die operative Business-Logik stabil ist.

## Grundprinzip

Der schnellste Weg zum ersten echten End-to-End-Betrieb ist:

**Storefront → Checkout → sichere Bestellung → Admin Bestellungen → Kitchen → Delivery**

Erst danach werden Komfort-, Integrations- und KI-Funktionen ausgebaut.

---

## Phase 1 – Ordering / Storefront fertigstellen

### Produktoptionen und Preisregeln

- Optionsgruppen vollständig im Admin konfigurierbar machen
- Pflicht / optional
- Minimum- und Maximum-Auswahl
- Anzahl inklusive
- Preis für jede weitere Auswahl
- individueller Preisaufschlag pro Option
- Beispiel: 1 Sauce inklusive, jede weitere Sauce gegen Aufpreis
- keine hart codierten Preisregeln im Storefront

### Storefront

- Produktdetails / Modal
- Optionsgruppen anzeigen
- Required / Min / Max validieren
- Preisaufschläge live berechnen
- korrekten Endpreis anzeigen
- bestehendes Köfteman-Design beibehalten
- mobil vollständig nutzbar

### Warenkorb

- identische Produkt-/Optionskombinationen zusammenfassen
- Menge erhöhen / verringern
- Position entfernen
- gewählte Extras und Optionen anzeigen
- Zwischen- und Gesamtsumme korrekt berechnen

**Definition of Done:** Ein Kunde kann Produkte inklusive Optionen zuverlässig konfigurieren und in einen korrekten Warenkorb legen.

---

## Phase 2 – Checkout

- Abholung / Lieferung wählen
- Name
- Telefonnummer
- E-Mail
- Lieferadresse bei Lieferung
- Bestellhinweise
- Zahlungsart auswählen
- Bestellübersicht vor Abschluss
- Eingaben validieren
- klare Bestellbestätigung

Später ergänzbar:

- gewünschte Abhol-/Lieferzeit
- Trinkgeld
- Gutscheincode
- Kundenkonto / gespeicherte Adressen

**Definition of Done:** Der Kunde kann den Bestellvorgang komplett bis zur finalen Bestätigung durchlaufen.

---

## Phase 3 – Sichere Order Creation

Öffentliche Bestellungen dürfen nicht über einen ungeschützten `anon INSERT` direkt in die Order-Tabellen geschrieben werden.

Benötigt wird eine sichere Server-/RPC-/Edge-Function-Schicht, die mindestens prüft:

- Tenant
- aktive Produkte
- aktuelle Produktpreise
- gültige Optionsgruppen
- Min-/Max-Regeln
- Optionspreise
- Verfügbarkeit
- berechnete Gesamtsumme
- Kundendaten
- gewählte Zahlungsart

Der Client darf den endgültigen Preis nicht bestimmen.

Zusätzlich:

- eindeutige Bestellnummer
- Order Items als Snapshot speichern
- gewählte Optionen als Snapshot speichern
- initialer Order-Status
- initialer Payment-Status
- Audit-/Order-Events vorbereiten

**Definition of Done:** Eine echte Bestellung wird sicher, tenant-isoliert und serverseitig validiert gespeichert.

---

## Phase 4 – Admin Bestellmanagement

Der Admin wird zur operativen Steuerzentrale des Tenants.

### MVP

- neue Bestellungen in Echtzeit anzeigen
- Bestellung öffnen
- Kunde / Adresse / Telefonnummer anzeigen
- Positionen und Extras sofort sichtbar
- Zahlungsart und Zahlungsstatus anzeigen
- Status ändern
- stornieren
- nach Status filtern
- Suche nach Bestellnummer / Kunde

### Zielstruktur Admin

Langfristige Hauptbereiche:

- Dashboard
- Bestellungen
- Produkte
- Kategorien
- Optionen / Extras
- Kunden
- Lieferung
- Öffnungszeiten
- Mitarbeiter / Rollen
- Zahlungen
- Gutscheine / Aktionen
- Integrationen
- Reporting
- Einstellungen
- später KI-Assistent

Der Admin soll modern, klar, schnell und nicht wie komplizierte ERP-Software wirken.

**Definition of Done:** Der Betrieb kann eingehende Bestellungen vollständig sehen und operativ bearbeiten.

---

## Phase 5 – Kitchen Dashboard

UX-Konzept siehe `docs/KITCHEN_DELIVERY_UX.md`.

Ziel:

**NEU → IN ZUBEREITUNG → FERTIG**

Anforderungen:

- große touchfreundliche Order Cards
- starke, klare Typografie
- Positionen und Extras ohne unnötiges Öffnen sichtbar
- Bestellalter / vergangene Minuten deutlich anzeigen
- möglichst wenige Klicks
- Realtime Updates über Supabase
- für Tablet / Küchenmonitor optimiert
- visuell hochwertig, ruhig und eindeutig

**Definition of Done:** Eine Kundenbestellung erscheint automatisch in der Küche und kann bis `ready` bearbeitet werden.

---

## Phase 6 – Delivery

UX-Konzept siehe `docs/KITCHEN_DELIVERY_UX.md`.

Ziel:

**ABHOLBEREIT → ZUGEWIESEN → UNTERWEGS → GELIEFERT**

Anforderungen:

- Lieferadresse
- Kunde
- Telefonnummer
- Zahlungsart
- Fahrerzuweisung
- Statusänderungen
- mobile Nutzung für Fahrer
- Realtime Updates

Später:

- Karte
- Routen
- optimierte Touren
- ETA

**Definition of Done:** Lieferung kann vom fertigen Küchenauftrag bis `delivered` sauber verfolgt werden.

---

## Phase 7 – Betriebsfunktionen

Nach dem funktionierenden End-to-End-Bestellfluss:

- Öffnungszeiten
- Sonderöffnungszeiten / Feiertage
- Online-Bestellung an / aus
- Abholung an / aus
- Lieferung an / aus
- Liefergebiete
- Mindestbestellwert
- Lieferkosten
- Fahrer
- Kundenverwaltung
- Mitarbeiter / Rollen / Berechtigungen
- Gutscheine
- Reporting
- Bestandswarnungen

---

## Phase 8 – Payments und Integrationen

- Stripe
- PayPal
- Barzahlung
- Resend E-Mail
- SMS Provider
- HelloCash Adapter / Sync
- Lexware Office Adapter / Sync
- Sync-Historie
- Fehlerstatus und Retry-Logik

Externe Systeme bleiben über getrennte Adapter angebunden.

### Werbe-Tracking (Meta, TikTok, Google Ads, Google Analytics)

Werbung auf Facebook, Instagram, TikTok und Google messen, pro Mandant im Admin eingerichtet und nur mit Einwilligung (§ 25 TDDDG). Details und Entscheidungen des Inhabers: `docs/WERBE_TRACKING.md`.

1. Kanäle im Admin: IDs, Zugriffsschlüssel in Vault, Schalter, Testmodus, Testereignis, auditierte RPCs für Admin, API und KI – Shop unverändert (umgesetzt)
2. Einwilligungsbanner, Einwilligungsprotokoll und Browser-Pixel (Meta, TikTok) (umgesetzt)
3. Server-Kaufereignisse (Conversions API, Events API) nur mit Einwilligung, mit Deduplizierung, Not-Aus und Statistik-Block (umgesetzt)
4. Google Ads Conversion mit Consent Mode v2 und erweiterten Conversions, nur mit Einwilligung (umgesetzt)
5. Google Analytics 4 in der Banner-Kategorie Statistik, kleines Banner nach Entwurf des Inhabers, Kanäle nur durch Inhaber/Admin (nicht die KI), Textvorschlag Datenschutzerklärung (umgesetzt)

---

## Phase 9 – Tenant KI-Assistent

Erst bauen, wenn die Business-Funktionen stabil sind.

Der Assistent soll wie ein Chat im Admin funktionieren und Daten abfragen sowie definierte Aktionen ausführen können.

Beispiele:

- „Wie viel Umsatz hatten wir heute?“
- „Welche Bestellungen sind verspätet?“
- „Setze Pommes auf nicht verfügbar.“
- „Ändere den Preis auf 4,00 €.“
- „Schalte Lieferung heute aus.“
- „Erstelle einen Gutschein für dieses Wochenende.“

### Architekturregel

Die KI bekommt **keinen freien Datenbankzugriff**.

Sie arbeitet ausschließlich über definierte, tenant-sichere Tools / Actions, z. B.:

- `get_orders`
- `get_sales_report`
- `update_product`
- `set_product_availability`
- `update_opening_hours`
- `create_coupon`

Jede Aktion muss dieselbe Business-Logik und Rechteprüfung benutzen wie der normale Admin.

Erster gebauter Agent (weiter aus, nur Köfteman und Küche, wenn eingeschaltet): der Küchen-Agent „Usta“ im Agent-Panel, Fragen zu Bestellungen und „Bestellung annehmen“ nach Bestätigung (`docs/KUECHEN_AGENT.md`).

### KI-Kosten

Jeder Modellaufruf wird je Betrieb gemessen und in EUR bewertet; Budget 30 € pro Monat, bei 100 % pausiert der Agent bis Monatsende oder bis der Inhaber das Budget erhöht (Backend-Regel). Stufe 1 ist gebaut: `docs/KI_VERBRAUCH.md`.

### Schreibaktionen

Lesende Aktionen können direkt beantwortet werden.

Kritische Änderungen sollen standardmäßig mit Vorschau / Bestätigung ausgeführt werden, z. B.:

`Pommes: 3,50 € → 4,00 €`

Danach erst „Änderung übernehmen“.

---

## Phase 10 – RAG, Dokumente und E-Mail

Nach dem KI-Assistenten wird die Wissensschicht ergänzt.

### Dokumente / Briefe

Tenant kann Fotos oder PDFs hochladen.

Pipeline:

**Upload → Dokumentanalyse → Text / strukturierte Daten extrahieren → Chunking → Embeddings → RAG**

Für Belege stehen die ersten Schritte schon (Text Seite für Seite, Sprache, Art, Kategorie, Felder und das Ereignis `document.indexable`); darauf setzt der Wissenskern auf: Teil 1 (Tabelle `knowledge_chunks` mit `pgvector`, Chunking, Vertex-Embeddings in der EU) und Teil 2 (Pseudonymisierung als Standard-Hook, Suche `search_knowledge_chunks_v1` über Embeddings, Admin-Chat mit Quellen über Claude in Vertex EU, der eingeschaltete Embeddings braucht) sind gebaut und noch ausgeschaltet (`docs/WISSENSKERN.md`).

Dokumenttypen z. B.:

- Rechnung
- Mahnung
- Vertrag
- Behördenbrief
- Lieferanteninformation
- allgemeine Korrespondenz

Strukturierte Felder können beinhalten:

- Absender
- Datum
- Betrag
- Rechnungsnummer
- Fälligkeit
- Dokumenttyp

Originaldateien in Supabase Storage, alle Daten tenant-isoliert.

### Invoice-Mailbox

Pro Tenant eine definierte Rechnungs-Mailbox / Weiterleitungsadresse.

Eingehende Rechnungen und Anhänge laufen automatisch durch dieselbe Dokument-Pipeline.

### Normale Tenant-Mailbox

Anbindung des echten Firmenpostfachs, z. B. Google Workspace oder Microsoft 365.

Der Assistent darf – abhängig von Berechtigungen –:

- Mails lesen
- Threads zusammenfassen
- offene Antworten erkennen
- Anhänge analysieren
- Antwortentwürfe erstellen

Senden von E-Mails standardmäßig erst nach Benutzerbestätigung.

### RAG / Knowledge Layer

Der Belege-Wissenskern (Teil 1: `knowledge_chunks` mit `pgvector`; Teil 2: Suche und Admin-Chat mit Quellen; noch ausgeschaltet) steht in `docs/WISSENSKERN.md`. Weitere Quellen (Briefe, E-Mails) folgen später; jede mandantenbezogene Zeile besitzt `tenant_id` und bleibt über RLS isoliert.

---

## Phase 11 – Business Briefing / „Was geht gerade ab?“

Später bekommt der Assistent zusätzlich eine Event-/Monitoring-Schicht.

Mögliche Events:

- neue Bestellung
- verspätete Bestellung
- neue Mail
- wichtige ungelesene Mail
- neue Rechnung
- Rechnung bald fällig
- Rechnung überfällig
- Lieferanten-Preiserhöhung
- niedriger Bestand
- ungewöhnliche Umsatzentwicklung
- fehlgeschlagene Integration

Daraus entsteht im Admin ein Bereich wie **„Heute wichtig“** und optional ein tägliches Briefing.

Beispiel:

- 2 neue Rechnungen, eine morgen fällig
- 1 Lieferant kündigt neue Preise an
- 1 Kundenmail wartet auf Antwort
- Cola-Bestand niedrig
- Umsatz gestern über / unter Vergleichswert

---

## Architekturregeln für KI / RAG

1. KI darf niemals Tenant-Grenzen überschreiten.
2. Jede Datenquelle muss `tenant_id`-bezogen sein.
3. RLS bleibt aktiv.
4. Keine freie SQL-Ausführung durch den Assistenten.
5. Schreibaktionen nur über definierte Tools / Business Actions.
6. Kritische Aktionen benötigen standardmäßig Bestätigung.
7. Dokumentoriginale und extrahierte Daten sauber trennen.
8. Audit-Log für KI-Aktionen vorsehen.
9. E-Mail-Rechte getrennt behandeln: lesen / Entwurf / senden.
10. AI darf nicht die Kernlogik oder Datenintegrität ersetzen.

---

## Aktuelle Priorität

**Jetzt ausschließlich den Kunden-Bestellfluss fertigstellen.**

Konkrete Reihenfolge:

1. Optionsgruppen und Preisregeln vervollständigen
2. Storefront-Preisberechnung vervollständigen
3. Warenkorb fertigstellen
4. Checkout bauen
5. sichere Order Creation bauen
6. Admin Bestellungen bauen
7. Kitchen Dashboard bauen
8. Delivery bauen
9. Betriebsfunktionen / Payments / Integrationen
10. KI-Assistent
11. RAG / Dokumente / Invoice-Mail / normale Mail
12. Business Briefing / proaktive Assistenz

Neue Features sollen diese Reihenfolge nicht unnötig unterbrechen, solange der End-to-End-Bestellprozess noch nicht vollständig funktioniert.
