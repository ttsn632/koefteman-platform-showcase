# Köfteman Design System / Tenant CI

## Zweck

Diese Datei definiert die visuelle Basis für alle Frontends der Plattform: Ordering, Checkout, Kundenkonto, Customer Success Page, Admin, Kitchen und Delivery.

Für Köfteman ist die bestehende Homepage bzw. Storefront die visuelle Source of Truth. Neue Oberflächen sollen sich sichtbar wie ein Teil derselben Marke anfühlen und nicht wie unabhängige SaaS-Templates.

Langfristig ist die CI mandantenfähig: Jeder Tenant soll im Admin seine eigene Markenidentität konfigurieren können. Köfteman dient als Default-/Referenz-Tenant.

Die Mandanten-CI gilt für die Oberflächen der Endkunden (Storefront, Checkout, Kundenkonto, Success Page). Admin, Küche und Lieferung sind das Werkzeug der Betriebe und folgen dem Admin-Design-System (Abschnitt „Admin“): weiße Fläche, Logo-Farben als gezielte Akzente, ein Theme für alle Mandanten; der Mandant erscheint dort nur mit seinem Logo oben links.

---

## Source of Truth für Köfteman

Primäre Referenzen im Repository:

- `preview/` – visuelle Referenz der Homepage / Storefront
- `preview/styles.css` – grundlegende Typografie, Abstände, Linien, Produktdarstellung und Interaktionsstil
- `apps/ordering/` – aktuelle React-Umsetzung der Storefront
- `apps/ordering/public/images/logo.svg` – aktuelles Köfteman-Logo
- `docs/KITCHEN_DELIVERY_UX.md` – UX-Richtung für Kitchen und Delivery

Bei visuellen Entscheidungen gilt: Die Homepage / Storefront hat Vorrang vor generischen UI-Konventionen.

---

## Köfteman CI – visuelle Grundrichtung

### Charakter

- klar
- direkt
- hochwertig
- modern
- selbstbewusst
- wenig dekorativer Ballast
- starke Typografie
- großzügiger Weißraum
- deutliche Hierarchie
- funktional statt verspielt

Die UI soll nicht wie ein klassisches Dashboard-Template aussehen. Sie soll trotz unterschiedlicher Einsatzbereiche als Köfteman erkennbar bleiben.

---

## Farben

Die Storefront verwendet als Basis:

- Ink / Text: `#121212`
- Warmes Papier / Hintergrund: `#fbf1dc` in der aktuellen Ordering-App
- Muted Text: ungefähr `#6e6b65`
- Linien / sekundäre Trennung: ungefähr `#d8d6d0`

Farben und Statusfarben für Admin/Kitchen/Delivery stehen in den Admin-Tokens (Abschnitt „Admin“), nicht in der Köfteman-CI.

Das Logo ist die primäre Markenreferenz für Köfteman und liegt unter:

`apps/ordering/public/images/logo.svg`

---

## Typografie

Die Homepage lebt von starker, kompakter Typografie mit deutlichen Größenunterschieden.

Grundregeln:

- kräftige Headlines
- enge Laufweite bei großen Überschriften
- klare, sachliche Fließtexte
- kleine Labels dürfen mit erhöhter Laufweite arbeiten
- keine unnötig verspielten Schriften
- Zahlen, Preise und Statusinformationen müssen sehr schnell erfassbar sein

Die Storefront nutzt Inter, selbst ausgeliefert über `@fontsource-variable/inter` (kein Abruf bei Google, `docs/LEGAL_TEXTS.md`; Systemschrift als Rückfall), siehe Abschnitt „Shop v2“. Eine spätere Tenant-Typografie kann konfigurierbar werden.

---

## Layout und Spacing

- großzügige Außenabstände
- klare vertikale Rhythmik
- Inhalte nicht unnötig in kleine Karten zerlegen
- Linien und Flächen sparsam einsetzen
- Produkt- und Bestellinformationen bevorzugt offen und lesbar darstellen
- mobile first
- Touch-Ziele großzügig dimensionieren

Checkout und Customer Success Page sollen sich wie eine direkte Fortsetzung der Storefront anfühlen.

Admin, Kitchen und Delivery folgen nicht der Storefront, sondern dem Admin-Design-System (Abschnitt „Admin“).

---

## Buttons und Aktionen

Primäre Aktionen:

- dunkler Hintergrund
- heller Text
- klar, direkt, ohne unnötige Effekte
- große, gut klickbare Flächen

Sekundäre Aktionen:

- ruhiger
- bevorzugt text- oder linienbasiert

Destruktive Aktionen müssen eindeutig getrennt sein.

Kitchen-/Delivery-Statusaktionen dürfen deutlichere Statusfarben verwenden, wenn dadurch die operative Lesbarkeit verbessert wird.

---

## Formulare

Formulare sollen:

- große Eingabefelder
- klare Labels
- wenig visuelles Rauschen
- eindeutige Fehlermeldungen
- große mobile Touch-Flächen
- nachvollziehbare Schrittführung

haben.

Checkout soll nicht wie ein fremder Payment-Provider wirken, solange sich der Nutzer innerhalb unserer Anwendung befindet.

---

## Produktdarstellung

Referenz ist der Shop v2 (Abschnitt „Shop v2“):

- Produktkarte mit Foto (4:3), Name (zwei Zeilen), kurzer Beschreibung, Preis und „+“; Allergene und Zusatzstoffe stehen im Produktfenster, nicht auf der Karte
- klarer Preis
- Optionen direkt verständlich
- ohne Rahmen, Ecken 5 px, keine Schatten auf Karten

Im Warenkorb müssen alle ausgewählten Optionen direkt unter dem jeweiligen Produkt sichtbar sein.

Eine Warenkorbposition ist editierbar und öffnet wieder die Produktkonfiguration mit der bestehenden Auswahl.

---

## Shop v2 („Papier“)

Beschlossen 31.10.2026 (UX-Entwurf v2, Shop-Ansichten „Papier“). Umsetzung: `apps/ordering/src/shop-v2.css` (zuletzt geladen), Icons `apps/ordering/src/icons.tsx`. „Papier“ ist das Standard-Preset; ein Betrieb kann ein anderes Preset aus dem Code haben (z. B. „Mint“), Logo und Name kommen aus dem Betrieb: docs/SHOP_DESIGN.md.

- **Farben:** Tinte `#121212`, Papier `#fbf1dc`, Muted `#6e6b65`, Linie `#d8d6d0`; Akzente sparsam: Logo-Rot `#d92423` (erste Angebots-Pille, Warenkorb-Zähler, Geschlossen-Hinweis, Laufband „Bald erhältlich“ ganz oben, `apps/ordering/src/soonNotice.ts`), Indigo `#443284` (Fokusring). Karten und Fenster `#fdf7ec`, Hover `#efe5cf`, Foto-Platz `#f1e4c8`, Eingabe-Rand `#8a857c`. Primärknöpfe und der Bestellknopf in Tinte.
- **Schrift:** Inter, Basis 16/24, nichts unter 12 px; Startzeile 44–88 px, Abschnitte 24/32, Produktname 17/22.
- **Ecken und Rahmen** (Entscheidung des Inhabers 17.11.2026, Vorschau „ohne Ränder, Ecken 5 px“): 5 px für Karten, Knöpfe, Kästen, Eingaben und Bilder; rund bleiben nur die Icon-Knöpfe im Kopf. Keine Rahmen und keine dunklen Linien: Karten und Kästen heben sich mit ihrem Kartenpapier `#fdf7ec` ab, Zweitknöpfe, „+“ und Mengen-Schalter mit `#efe5cf`; der Geschlossen-Hinweis und Fehler behalten ihren roten Balken links, die gewählte Karte (Abholung/Lieferung, Zahlung) einen Ring in Tinte. Hellgraue Linien `#d8d6d0` bleiben nur zwischen den Zeilen von Warenkorb, Optionen und Kasse, Eingabefelder behalten ihren Rand `#8a857c` (3:1). Fokus: Ring 2 px. Alle Radien laufen über `--r-ctl`, `--r-card`, `--r-pill` (in „Papier“ alle 5 px), damit ein Preset sie ändern kann.
- **Icons:** Lucide (wie das Admin), 16–22 px, Strich 1,75; immer mit sichtbarem Text oder Namen.
- **Touch-Ziele:** ab 44 px.
- **Kopf:** sticky, 64 px (Handy 56), Glas (Papier 92 %, Weichzeichner), Logo, Schalter Abholung/Lieferung (gilt für die Kasse; auf dem Handy ausgeblendet), Konto und Warenkorb.
- **Infozeile** über den Angeboten (`apps/ordering/src/shopInfo.ts`): „Geöffnet bis 22:00“ (nur solange Bestellungen angenommen werden; ohne passendes Zeitfenster „Jetzt geöffnet“; geschlossen nennt der Hinweis die nächste Öffnung) · „Abholung ca. 15 Min.“ · „Lieferung ca. 40 Min.“ (nur bei aktiver Lieferung) · Straße. Abhol- und Lieferzeit pflegt der Betrieb unter Einstellungen → Öffnungszeiten (`tenants.pickup_minutes`, `delivery_minutes`, 1–240); was nicht gesetzt ist, fehlt.
- **Kategorien-Leiste:** direkt unter dem Kopf auf jeder Breite sticky, waagerecht scrollbar, Chips 40 px, aktive Kategorie in Tinte. Scroll-Spy setzt `aria-current="location"` und hält den Chip im Blick; Antippen scrollt den Abschnitt unter die Leiste, bei „Bewegung reduzieren“ ohne Animation.
- **Raster:** Spalten Handy (< 640 px) 2, Tablet (640–899) 3, Tablet quer (900–1199) 4, Desktop (≥ 1200) 3 plus Warenkorb-Spalte (340 px, sticky). Die ganze Karte öffnet das Produkt, „+“ liegt als eigener Knopf darüber: ohne Optionen legt es direkt in den Warenkorb (Hinweis „… im Warenkorb“), sonst öffnet es das Produktfenster.
- **Mini-Karten** ohne Bild für Toppings und Saucen (Abschnitt heißt „Topping…“, „Sauce…“, „Soße…“ oder „Dip…“).
- **Ohne Foto:** dieselbe Karte wie jedes andere Produkt, auch auf dem Handy (Inhaber 30.11.2026: „ja wie die anderen produkte auch wie immer“); statt des Fotos ein neutraler Platz, beiges Food-Feld mit dem Logo des Betriebs (gedämpft, ohne Logo sein Name), keine Zeichnung. Kein Abschnitt fällt mehr auf Zeilen zurück.
- **Menüs:** die Sektion „Menüs“ steht immer zuerst, direkt unter Kopf und Abholung/Lieferung-Schalter (Inhaber 30.11.2026: „einfach lieferung abholung über die menüs“); erst danach folgen Geschlossen-Hinweis, Info-Zeile, Angebots-Pillen, Angebots-Banner und Freunde-werben-Karte, dann die übrigen Sektionen (ohne Menüs stehen diese Blöcke wie bisher vor der ersten Sektion). Ab 640 px die einzige Wisch-Reihe (Coupon-Banner 16:9, `docs/MENU_BANNER.md`; eine Banner-Karte ist nur das Banner, Name und Preis stehen darauf, nur ein Menü ohne Banner hat darunter Name und Preis): Snap, Banner immer ganz (16:9, contain), Pfeile, die am Rand verschwinden; die Reihe ist eine beschriftete Region; mit Fokus darauf springen Pfeil links/rechts je eine Karte. Auf dem Handy (unter 640 px) stehen die Menüs als Kacheln, zwei nebeneinander, ohne Wischen: oben das Banner als Karten-Zuschnitt (4:3) ganz (contain; ohne Banner das Foto mit Etikett „Menü“ und „Du sparst …“), darunter Name (umbricht statt abzuschneiden), durchgestrichener Einzelpreis und Menüpreis, beide einzeilig am Fuß der Kachel (zu schmal für beide, etwa ein Preis ab 100 € bei 320 px: der Einzelpreis rückt über den Menüpreis), die Kacheln einer Reihe gleich hoch (Preise auf gleicher Höhe (Inhaber 30.11.2026: „die preise müssen bei den kacheln immer auf gleicher höhe sein“)); ein Tipp öffnet das Menüfenster. Vorgeladen wird auf dem Handy der Karten-Zuschnitt, sonst das 16:9-Banner (`docs/SHOP_LADEZEIT.md`).
- **Angebote:** umbrechende Pillen unter der Startzeile (`docs/AKTIONEN_COUPONS.md`).
- **Fenster:** Produkt- und Menüfenster mittig (max. 640 px), auf dem Handy von unten; im Produktfenster wählt „− 1 +“ neben „In den Warenkorb“ die Menge (eine Position, beim Bearbeiten die Menge der Position); Warenkorb von rechts (440 px), auf dem Handy von unten. Unter 1200 px steht die Warenkorb-Leiste („Warenkorb ansehen“) unten.
- **Optionen im Fenster** (`packages/shop-ui/src/options.css`, Regeln in `docs/OPTION_RULES.md` „Schritte und Kacheln“): die Schritte als nummerierte Reiter (erst Zutaten, dann Soße), je Schritt die Beschreibung der Gruppe (ohne Beschreibung ihre Preisregel) und die Optionen als quadratische Kacheln, vier nebeneinander (Handy kompakt drei: rundes Bild, Name, Etikett; die Wahl eines Menü-Slots zwei größere, `docs/OPTION_RULES.md`), mit Preis-Etikett („gratis“ grün, „+0,30 €“), einzeilig immer am Fuß der Kachel, bei − n + darunter (Preise auf gleicher Höhe (Inhaber 30.11.2026: „die preise müssen bei den kacheln immer auf gleicher höhe sein“)); gewählt: roter Rand, hellrote Fläche, rotes Häkchen, die Schrift bleibt dunkel. Im Fuß „Weiter →“ bis zum letzten Schritt, dann „In den Warenkorb · Preis“; der Knopf nimmt den Platz neben „Zurück“ (zu eng: eine eigene Zeile) und kürzt ab 320 px Breite seine Worte mit „…“, der Preis bleibt ganz; unten Platz für die Safe-Area.
- **Dialog-Bausteine** (`packages/shop-ui`): Fortschritt und Bestandteile des Menüs, Optionsgruppe und -kachel, Schritt-Reiter, die Beschriftung des Hauptknopfs, die Preiszeile des Fensters (`DialogPrice`), die Allergenzeile (`FoodCodes`, Daten und Kürzel in `@koefteman/orders/food`) und die Menü-Karte (`MenuCard`, CSS `menu-card.css`) sind reine Anzeige-Bausteine (`dialog.tsx`, kein Zustand, keine Preise); Shop (`MenuDialog.tsx`, `OptionGroups.tsx`) und Kiosk (`apps/admin/src/KioskConfigurator.tsx`) füllen sie aus ihrem eigenen Zustand. Ihr CSS (`options.css`, `menu-dialog.css`, `menu-card.css`) lädt der Shop an der alten Stelle seiner Kaskade; `papier.css` bringt die Farben, Schrift und den Rahmen des Dialogs (Etikett, Titel, Gruppe, Fehlerzeile, Fuß mit „GESAMT“ und Hauptknopf) für eine Seite außerhalb des Shops, nur innerhalb von `.shop-ui` (Tokens wie `shop-v2.css`, `packages/shop-ui/tests/papier.test.mjs`).

---

## Checkout

Checkout ist Teil derselben CI wie die Homepage.

Geplante Schritte:

1. Bestellart
2. Kunde / Gast oder Konto
3. Liefer- bzw. Abholdaten
4. Zahlung
5. Überprüfen und Bestellen

Eine Bestellnotiz gehört zur gesamten Bestellung, nicht zu einzelnen Produkten.

---

## Customer Success Page

Die Customer Success Page ist die kundenfreundliche Darstellung derselben Bestelldaten, die später auch Admin und Kitchen verwenden.

Sie zeigt mindestens:

- Bestellnummer
- Status
- Bestellart
- Zeitpunkt / erwartete Zeit
- Kundendaten
- Lieferadresse falls vorhanden
- Zahlungsart und Zahlungsstatus
- alle Produkte
- Mengen
- alle gewählten Optionen je Produkt
- Preisaufschläge
- Bestellnotiz
- Zwischensumme
- Rabatt / Gutschein
- Liefergebühr falls vorhanden
- Gesamtbetrag

Diese Ansicht ist gleichzeitig visuelle und strukturelle Referenz für die spätere Kitchen-Karte.

---

## Kitchen Dashboard

Kitchen muss besonders klar, groß und touchfreundlich sein.

Grundstruktur:

`NEU → IN ZUBEREITUNG → FERTIG`

Jede Karte zeigt dieselben Kerndaten wie die Customer Success Page, aber operativ verdichtet:

- Bestellnummer
- verstrichene Zeit
- Abholung / Lieferung
- Produkte und Mengen
- alle ausgewählten Optionen unter jedem Produkt
- eine zentrale Bestellnotiz
- relevante Kunden-/Abholinformationen
- große Statusaktion

Keine Informationen dürfen nur aus dem aktuellen Produktkatalog rekonstruiert werden. Die Kitchen-Karte verwendet Order-/Order-Item-Snapshots der tatsächlichen Bestellung.

---

## Admin

Entscheidung vom 19.10.2026 (Richtung A „Klar“ plus Betriebsmodus aus C), verfeinert am 31.10.2026 zu „Klar 2“ (v2: weiß, Marke, Glas): Der Admin ist ein ruhiges, dichtes Werkzeug mit 13-px-UI-Basis, einer weißen Fläche und den Logo-Farben als gezielten Akzenten. Branchenneutraler Kern plus Branchenmodule: Theke gehört zum Kern der Navigationsgruppe „Betrieb“ (`docs/THEKE.md`); Küche und Lieferung sind die Gastronomie-Module derselben Gruppe.

### Redesign Stufe 1: Admin-Theme (02.12.2026)

Auftrag des Inhabers: „ich will dass unser admin extrem professionell aussieht“ (Vorbild ona.com: ruhig, kräftige klare Schrift statt dünn, viel Weißraum, feine Linien, schwarze Primärknöpfe, weiche Verläufe nur als Akzent). Das Theme liegt in `apps/admin/src/ui/admin-tokens.css` über den Basis-Tokens und gilt nur auf der Admin-Seite (`<html data-app="admin">` in `index.html`); Küchen-Host, Kiosk, Kundendisplay und die Usta-App lesen weiter nur die Basis-Tokens, bleiben immer hell und sehen aus wie bisher. Was sich am Aufbau ändert, läuft über neue Tokens, deren Basiswert den bisherigen Look hält (`--glow: none`, `--font-display` = `--font-sans`, `--t-page` = `--t-h1` der jeweiligen Dichte, `--font-weight-page` 600, `--radius-button` = `--radius-sm`).

- **Flächen:** Seite Off-White `#f6f5f2`, Karten weiß mit Haarlinie `#e7e5df`, Text Tinte `#0f0f12`, gedämpft `#5c5b61`.
- **Aktionen:** Primärknopf schwarz (Tinte) als Pille (`--radius-button` = `--radius-pill`); ein Akzent, kein Indigo mehr im Admin. `--glow` (zwei weiche Verläufe, warm und kühl) nur hinter der Begrüßung der Übersicht und im Kopf des Agent-Panels.
- **Schrift:** Geist (selbst gehostet, `@fontsource-variable/geist`) mit 500 als Grundgewicht, UI 14/20, Lesetext 15/24; Seitentitel in Instrument Serif (`@fontsource/instrument-serif`, `--font-display`, `--t-page` 40/44, Begrüßung `--t-hero` 48/52).
- **Raster:** Abstände, Radien (8/12/16) und Maße im 8-px-Raster; Seitenleiste 232, Kopfleiste 64, Inhaltsbreite 1200.
- **Shell:** schlanke Seitenleiste mit den Gruppen Betrieb (ohne Überschrift: Übersicht, Bestellungen, Theke, Kiosk, Küche, Lieferung, Sortiment, Zutaten), Büro (Belege, Personal, Temperaturen, Rechtstexte), Wachstum (Marketing, Statistik, Kunden, Newsletter, Treue, Empfehlungen, Upselling, Banner, Werbemittel, Flyer, Prüfliste) und System; jede Seite und die Sichtbarkeit je Rolle bleiben gleich. Die Suche sitzt in der Kopfleiste: ⌘K öffnet Usta (das Agent-Panel), wo Usta auf der Seite live ist, sonst die Palette; ⇧⌘K und „Seiten und Befehle“ in der Seitenleiste (auf dem Handy in der Schublade) und im Kopf des Agent-Panels öffnen immer die Palette, ⌘K schließt sie wieder. Das Agent-Panel startet auf breiten Bildschirmen offen. Druckansichten (HACCP-Bericht, Personalbogen, Vertrag) nehmen immer die hellen Werte.
- **Übersicht** (`Home.tsx`, `homeModel.ts`): Begrüßung mit der Zeile des Tages, vier Kennzahlen (Umsatz, Bestellungen mit Ø-Bon, Offen, Ø Wartezeit), die Live-Bestellungen (offene von jedem Tag, erledigte nur von heute) und „Usta · braucht dich“ (Zahlung prüfen, annehmen, HelloCash, fällige Messrunde, Belege, übrige Schritte, Go-live-Prüfungen) aus vorhandenen Abfragen; ohne Kundennamen, Telefon oder Adresse, also ohne eigene Maskierung im Vorführ-Modus. Sobald Ustas eigener Ereignis-Feed (Inhaber-App) da ist, ersetzt er die Quellen in `ustaEvents`. Der Küchen-Host behält seine bisherige Übersicht (`Overview.tsx`).
- **Vorbereitet:** `[data-contrast='high']` (kräftige Linien, gedämpfter Text = Text, Steuerelemente 48/56/64) für die Küche in einer späteren Stufe; noch nirgends gesetzt.

### Stufenplan

1. **Admin-Grundlage** (diese Stufe): Tokens und Theme, Hell/Dunkel, Seitenleiste, Kopfleiste mit Suche, Übersicht. Bestehende Seiten erben die Tokens, ihre Funktion bleibt.
2. **Admin-Seiten nach der Vorschau**, eine pro PR: Bestellungen, Sortiment (Produkte), Belege & Briefe, Personal, HACCP, Marketing, Einstellungen; dabei die Benennungen der Vorschau.
3. **Theke** (im Admin und auf dem Küchen-Host): schnell, große Ziele, eine Hand.
4. **Küche** (kueche.koefteman.example): groß und kontrastreich, aus 2 m lesbar, dunkel, mit Handschuhen bedienbar: das Theme mit `data-contrast="high"` und dunklen Flächen.
5. **Lieferung:** klar auf Tablet und Handy, Fahrerrolle im Betriebsmodus.
6. **Kundendisplay und Kiosk:** behalten den beigen Köfteman-Look (Shop v2 „Papier“); nur die Schrift angleichen und polieren.

### Tokens

Alle Farben, Schriftgrößen, Abstände, Radien, Schatten, Bewegungen und Touch-Höhen stehen in `apps/admin/src/ui/tokens.css` (Basis, die Werte unten) und für den Admin zusätzlich in `admin-tokens.css` (Stufe 1, oben); Komponenten und Seiten verwenden nur `var(--…)`. `apps/admin/tests/design-system.test.mjs` prüft: keine Farbwerte außerhalb der `*tokens.css`; Schriftgrößen und `font`-Kurzschreibweisen nur aus der Skala; Gewichte nur 400/500/600 (außer im Betriebsmodus), keine Versalien (außer im Kiosk des Gastes, `kiosk.css`, `docs/KIOSK.md`); jede gelesene Custom Property ist definiert; Textfarben erreichen auf ihren Flächen WCAG AA (4,5:1), Eingabekanten und das Logo-Rot als Kante 3:1; Dunkel nur im Admin-Theme (`prefers-color-scheme` und `data-theme` nur in `admin-tokens.css`; der Küchen-Host mit `color-scheme` `only light` und weißer `theme-color`, die Admin-Seite mit `light dark`); `--color-panel-muted` kommt nur bei deaktiviert, Laden (Skelett) und Fortschrittsspur vor; Aura, Glas der Shell-Ebenen und der schwebenden Ebenen sowie der Glanz des Primärknopfs sind angewendet, jedes `backdrop-filter` mit `-webkit-`-Gegenstück.

- **Flächen:** eine weiße Fläche für alles (`--color-surface` = `--color-panel` = `#ffffff`); auch die Spalten der Boards (`--color-lane`) sind weiß. Trennung über Haarlinien `--color-line` (`#e7e7ec`) / `--color-line-strong` (`#d4d4dc`) und `--color-line-subtle` (Tabellenzeilen) und über Abstand. Karten, Tabellen, Tabellenkopf, Kartenfuß, Kanban-Spalten, Code-Chips, Vorschaukästen und Neutral-Badges sind weiß bzw. umrandet, nie grau gefüllt. `--color-panel-muted` (`#f4f4f7`) nur mit Bedeutung: deaktiviert, Skelett, Fortschrittsspur. Einzige graue Tabellenzeile: `--color-row-inactive` (`#ececf0`) hinterlegt in Sortiment → Produkte jedes Produkt, das gerade nicht bestellbar ist (ausgeblendet, bald verfügbar, ausverkauft, archiviert; Klasse `product-inactive`); bestellbare bleiben weiß. Hover `--color-hover`, Auswahl `--color-selected` bzw. Indigo weich.
- **Marke:** `--color-brand` Indigo `#443284` und `--color-brand-red` Logo-Rot `#d92423`. Die Werte sind vorerst fest für Köfteman hinterlegt; sie aus den Tenant-Einstellungen zu lesen (mit neutralem Rückfall) ist ein Folgeschritt.
- **Aktionen:** Indigo als Primärfarbe (`--color-primary`, Primärknopf, Schalter, Checkbox) und Akzent (`--color-accent`, `--color-accent-text`, `--color-accent-soft` `#efecfa` für aktive Navigation, Auswahl und Info-Hinweise).
- **Bestellstatus:** „Neu“ voll im Logo-Rot mit weißer Schrift (`--color-status-new-bg`, `--color-on-status-new`), Angenommen Indigo, In Zubereitung Bernstein `#92400e`, Fertig Grün, jeweils mit feiner Kante; Erledigt und Storniert als Umriss. Rückmeldungen `--color-ok|warn|danger` mit `-bg` und `-line`; `--color-alarm` (Logo-Rot) für Alarm-Pille und Navigations-Zähler, `--color-alarm-soft` für die Alarm-Liste.
- **Kanten:** `--color-control-line` (`#8a8a91`) für Eingaben, Checkboxen und Schalter, mindestens 3:1 (WCAG 1.4.11). Fokus: `--ring` (1 px Akzent plus 4 px Halo) auf allen Elementen, Eingaben Akzentkante plus `--focus-ring`.
- **Glas:** `--glass` / `--glass-strong` (Weiß 72 % / 88 %), `--glass-line`, `--blur` (`saturate(180%) blur(18px)`) und `--aura` (zwei schwache Verläufe Indigo/Rot in den oberen Ecken). Glas nur für Ebenen über Inhalt; ohne `backdrop-filter` wird es per `@supports not` zur vollen Fläche. Die Aura liegt hinter dem ganzen Admin (`.app-shell`) und hinter der Anmeldung. Seitenleiste und Kopfleiste sind `--glass` mit `--blur` und `--glass-line` als Kante; die Kopfleiste liegt ab 641 px über der Seite, die Seite beginnt unter ihrer gemessenen Höhe (`--topbar-offset`) und läuft beim Scrollen darunter durch, sticky Teile halten unter ihr. Das Glas liegt dort auf einer `::before`-Ebene, damit Kopf- und Seitenleiste nicht zum Bezugsrahmen fester Kinder werden (Chip-Panels auf dem Handy). Dialoge, Sheets, der alte `.modal`, Popover (auch Betriebs- und Benutzermenü), die überlagerte Seitenleiste und die Handy-Schublade nutzen `--glass-strong` mit `--blur` und einer inneren `--glass-line`-Kante; der Annahme-Chip `--glass-strong`.
- **Schrift:** Inter (selbst gehostet über `@fontsource-variable/inter`, keine Anfrage an einen Font-Dienst), `cv11`/`calt`; tabulare Ziffern (`tnum`) nur punktuell an Kennzahlen, numerischen Tabellenspalten und Ticketnummern, nicht global. Rollen als Größe/Zeilenhöhe `--t-*` (für `font:`) mit Laufweite `--tr-*`: Mikro 11/16, Caption 12/16, **UI 13/20 (Basis)**, Lesetext 14/22, Abschnitt 14/20/600, Titel 16/24/600, Seitentitel 20/28/600, Kennzahl 24/32/600, Display 28/36/600. `--font-size-*` sind die Größen allein; die alten Namen bleiben als Aliase (`sm` = Caption, `md` = UI, `lg` = Titel, `xl` = Seitentitel, `2xl` = Kennzahl), dazu `micro`, `body`, `display`. Gewichte nur 400/500/600 (`--font-weight-regular|medium|semibold`); `--font-weight-bold` ist 600 und nur im Betriebsmodus 700. Großbuchstaben entfallen; Gruppenlabels und Eyebrows sind normale 12-px-Captions.
- **Abstände** im 4-px-Raster (`--space-1` … `--space-12`); Karten-Innenabstand 16 px.
- **Radien:** `--radius-xs` 4 (Badge, Code), `--radius-sm` 6 (Button, Eingabe, Navigation), `--radius-md` 8 (Karte, Tabelle), `--radius-lg` 12 (Dialog, Sheet, Popover; Ausnahme sticky Theken-Bestellpanel `.theke-order`), `--radius-pill`.
- **Tiefe:** Karten und Tabellen haben eine 1-px-Linie und keinen Schatten. Der Primärknopf (`.btn-primary` und der klassenlose `<button>`) trägt `--shadow-primary`, einen feinen Glanz mit Indigo-Schein, beim Fokus den Ring. `--shadow-pop` für Popover und Toast, `--shadow-dialog` für Dialoge, Sheets und die überlagerte Seitenleiste.
- **Steuerelemente:** `--control-height` 32 px mit Maus (`-sm` 28, `-lg` 36), auf Touch-Geräten 40/36/44, im Betriebsmodus 48/40/56; `--row-height` 40 (Touch 48, Betrieb 56), `--nav-item-height` 30 (Touch 40), `--chip-height` 28 (Touch 40). Schalter 32 × 18, Badges 20 px.
- **Bewegung:** `--d-1` 120 ms (Hover, Drücken), `--d-2` 160 ms (Popover, Menüs, Toasts), `--d-3` 220 ms (Sheets, Dialoge), `--ease-out`, `--ease-in-out`, `--d-pulse` 1,6 s nur für den Alarm. Bei `prefers-reduced-motion` höchstens 100 ms und kein Puls.
- **Layout:** Seitenleiste 240 px, Icon-Leiste 56 px, Kopfzeile 48 px, Agent-Spalte 384 px (`--agent-width`), Inhaltsbreite 1120 px.
- **Kennzahlen** (`KeyFigure`): optional eine Indigo-Symbolkachel (`icon`) vor dem Label und der Hinweis als grüne bzw. rote Trend-Pille mit Trendpfeil (`trend="up|down"`); `chart` nimmt eine kleine Verlaufslinie (`Sparkline`) unter dem Hinweis auf. Mehrere Kennzahlen in `.key-figures` bilden eine Leiste: eine umrandete Karte, die Zellen ohne Abstand und durch Haarlinien getrennt (auch beim Umbruch).

### Hell und Dunkel

Der Admin (admin.koefteman.example) folgt der Systemeinstellung (`prefers-color-scheme`), außer die Person wählt im Benutzermenü unter „Darstellung“ Hell oder Dunkel oder schaltet mit dem Knopf in der Kopfleiste um; die Wahl gilt je Person in diesem Browser (`koefteman-admin-theme:<E-Mail>`, vor der Anmeldung die letzte Wahl `koefteman-admin-theme-last`). `data-theme` auf `<html>` steht nur bei Hell oder Dunkel; die dunklen Werte stehen in `admin-tokens.css` zweimal gleich (System dunkel und Wahl Dunkel), der Test prüft, dass sie gleich bleiben und WCAG AA erreichen. Die Browserleiste nimmt die Seitenfarbe des gezeigten Themes (`THEME_COLORS`). Der Küchen-Host (kueche.koefteman.example) bleibt immer hell (`applyLightTheme`, `color-scheme: only light`), bis Stufe 4 ihn neu gestaltet; die alte Geräte-Wahl `koefteman-admin-theme` wird entfernt.

### Betriebsmodus

Für Bildschirme, die im laufenden Betrieb mit einer Hand, auf Abstand oder nebenbei bedient werden (Küchen-iPad, Theken-iPad, Fahrer-Handy): dieselben Farben und Komponenten, aber `data-density="betrieb"` schaltet die Tokens auf größere Schrift (UI 16/24, Caption 14/20, Titel 20/28, Seitentitel 24/32, Kennzahl 32/40) und 48-px-Touch-Ziele (klein 40, groß 56); Hervorhebungen (`--font-weight-bold`) sind dort 700. Automatisch aktiv auf „Theke“, „Küche“ und „Lieferung“ (dort nur für Seite und Kopfzeile, die Seitenleiste behält ihre Standardgröße) sowie in jeder Ansicht der Rollen Küche und Fahrer (dort auch die Seitenleiste); `densityFor` und `navDensityFor` in `apps/admin/src/themeModel.ts`. Auf Theke und Küche ist die Seitenleiste wie auf dem iPad eine Icon-Leiste (volle Breite für die Arbeitsfläche). Die Rolle Küche hat keine Seitenleiste: ihre Seiten stehen als große Reiter in der Reihenfolge und mit den Namen des Küchen-Hosts (Übersicht, Bestellungen, Theke, Küche, Temperaturen, Stempeluhr; Kontrastvariante `data-contrast="high"`, 56 px, der offene in Tinte gefüllt (`--kitchen-ink`), rote Zahlen, seitlich scrollbar) unter der Kopfzeile; in der Kopfzeile links der Betrieb, am rechten Ende Benutzer und „Abmelden“ (`AppShell` mit `tabs` und `onSignOut`, `navLayoutFor` und `navTabs` in `apps/admin/src/sidebarModel.ts`); ebenso der Küchen-Host (`docs/KUECHE_SUBDOMAIN.md`).

- Küchentickets zeigen Artikel, Extras, Hinweise zur Zubereitung und die Bestellnotiz ohne Aufklappen, nie Preise; eine große Aktion pro Ticket.
- Fahrerkarten zeigen die Adresse als größtes Element, den Bar-Betrag hervorgehoben, „Navigation“ und „Anrufen“ direkt und darunter den einen nächsten Schritt.
- Das Alter jeder Bestellung steht in Minuten auf der Karte, ab 20 Minuten rot, solange die Bestellung offen ist; abgeschlossene oder stornierte Bestellungen zeigen keinen Verzug.

### Komponenten

In `apps/admin/src/ui/`: `AppShell` (UX v2: Seitenleiste mit Betrieb oben links – das Logo frei ohne Kachel oder, ohne Logo, Kachel mit Anfangsbuchstabe und Name; Betriebswechsel im Popover –, „Seiten und Befehle“, den Gruppen aus Redesign Stufe 1 (oben, „Shell“; `NAV_GROUPS` in `sidebarModel.ts`) und, nur mit eigenem Personalbogen, „Persönlich“ mit Badges in drei Arten (Alarm rot, Agent Indigo, neutral umrandet) und dem Benutzer-Knopf mit Menü (Einstellungen, Tastenkürzel, für Plattform-Admins „Plattform-Konsole“, Abmelden) im Fuß; die Plattform-Konsole hat unter `/plattform` eine eigene Shell (`PlatformShell.tsx`: dieselbe `AppShell` ohne Betriebswechsel, Suche und Agent, `docs/PLATTFORM_KONSOLE.md`); unter 1200 px Breite eine Icon-Leiste; auf dem Handy statt einer Tab-Leiste eine Schublade mit derselben Seitenleiste. Kopfzeile einzeilig: Suchfeld links (in der Plattform-Konsole der Pfad „Gruppe › Seite“), rechts Bestellannahme (auf dem Handy in der Schublade), ein Alarm-Chip, Hell/Dunkel und der Knopf „Agent“ (⌘J; nicht auf Küche, Temperaturen, Arbeitszeiten, Theke, Lieferung, Personal und Mein Personalbogen); wird sie schmal (gemessene Breite unter 1000 px, z. B. 1440 px mit offenem Agent-Panel), gibt zuerst die Suche nach, dann werden Bestellannahme, Alarm (mit Zahl) und „Agent“ zu Symbolknöpfen mit vollem Text als Tooltip und zugänglichem Namen, so bricht sie nie um. Standardseiten höchstens `--page-max` breit und zentriert, Arbeitsflächen – Bestellungen, Theke, Küche, Sortiment, Belege – volle Breite. Die Palette `CommandPalette` (wann ⌘K, ⇧⌘K und „Seiten und Befehle“ sie öffnen: Redesign Stufe 1 oben; v2 „Suchen oder fragen“: Glasdialog, auf dem Handy Vollbild, Bereiche, gruppierte Zeilen für Seiten, Datensätze und Befehle, ↑↓ ↵ ⌘↵ esc; Modell in `commandPaletteModel.ts`); Fragen an das Wissen und der Agent zeigen bis zu ihrer Freischaltung „Noch nicht aktiv“. Der Agent (`AgentPanel`, `agentModel.ts`): ab 1200 px eine eigene 384-px-Spalte aus Glas (standardmäßig offen; Öffnen oder Schließen gilt für diesen Besuch), auf dem iPad schwebend über der Seite mit Abdunklung, auf dem Handy unten die Leiste „Frag den Agenten zu „Seite“ …“ und ein Blatt von unten; Kopf „Agent · Noch nicht aktiv“, Reiter Chat / Freigaben (n) / Verlauf (Verlauf: Änderungen aus `tenant_admin_audit_events`, Mensch, Agent oder automatisch), „Sieht: …“ (abschaltbar), zwei Vorschläge der Seite, Eingabe mit Anhängen und Sprache, darunter „Kundendaten nur pseudonymisiert · Änderungen mit Risiko brauchen deine Freigabe“; bis zur Freischaltung sind Eingabe und Vorschläge gesperrt und es verlassen keine Daten das System (erste Freischaltung: Usta, der Küchen-Agent, `docs/KUECHEN_AGENT.md`). Nachrichten (Blase, Agent-Text mit nummerierten Quellen, Werkzeugzeile, Vorschlagskarte, Freigabe-Karte, Karte einer neuen Bestellung) in `AgentMessages`, Tabellen-Vorschläge (Leiste, Zeile, alt → neu, ✓ / ✗) in `AgentSuggestions`, der Verlauf in `Timeline`; dazu `Popover` (Menü an einem Knopf) und `BrandMark`), `Button` / `ButtonLink` (primär, sekundär, ghost, gefährlich; Größe „lg“ für die Kartenaktion im Betriebsmodus — dabei Icons 20 px), `Icon` (Lucide über `lucide-react`, exakt gepinnt in `apps/admin/package.json`; Namen und Zuordnung in `Icon.tsx`; Standard 16 px in Navigation, Buttons und Tabellen, 14 px in Meta und Badges, 20 px über `Button`/`ButtonLink` mit `size="lg"`; Strich 1,5 px absolut (`absoluteStrokeWidth`); immer neben sichtbarem oder `aria-label`-Text; KI-Aktionen nutzen `sparkles`), `Field`, `Select`, `Switch`, `Segmented`, `StatusBadge`, `Panel`, `ListRow`, `Notice`, `Sheet` (Bottom-Sheet auf dem Handy, Dialog sonst; mit `side="right"` das Bearbeiten-Panel am rechten Rand, 520 bzw. 560 px, Kopf mit Bild und Unterzeile, fester Fuß mit Hinweis und Speichern), `EmptyState` (Symbolkachel in Indigo, Titel 14/600, Text und nächster Schritt, ohne Rahmen), `SaveBar`, `KeyFigure` (Kennzahl mit Hinweis), `Checklist` (Schritte zu einem Ziel, offen oder erledigt, mit Aktion), `PageHeader` (Seitentitel 20/600 ohne Überzeile, Beschreibung, Aktionen rechts, auf dem Handy volle Breite darunter; `PageActions` legt die Aktionen eines Seitenteils in den Kopf), `ReviewCard` (Fall zur Entscheidung, z. B. Empfehlungen und Prüfliste: Titel mit Status, Hinweise als gelbe Chips, Fuß mit Notiz und Entscheidung), `SubNav` (Abschnittsliste links neben dem Inhalt, z. B. Einstellungen; unter 900 px eine Zeile darüber), `Tabs` (Unterstrich-Tabs mit Zähler, 2-px-Linie in Indigo, Pfeiltasten), `DataTable` (Tabelle in einer Karte: Werkzeugzeile mit Suche, Filtern und „Spalten“, Auswahlspalte mit Sammelaktionen, Zeilenaktionen erst beim Überfahren und auf Touch immer, Zahlen rechtsbündig mit Tabellenziffern, Fußzeile mit Anzahl; auf dem Handy werden die Zeilen zu Karten) und `Menu` (Aktionsmenü hinter einer Schaltfläche, z. B. „Mehr“ in einer Zeile oder „Spalten“; dieselben Menüzeilen wie der `Popover` der Shell). `StatusBadge` kennt zusätzlich `agent` (Indigo getönt) und `brand` (Indigo voll). Was noch kein Backend hat, steht in der Oberfläche wie in v2 und trägt „Noch nicht aktiv“ (z. B. „Import“ im Sortiment). Neue Oberflächen verwenden diese Komponenten; ältere Seiten nutzen noch eigene Klassen, die bereits auf den Tokens liegen, und werden Seite für Seite umgestellt.

Die wichtigsten täglichen Bereiche (Übersicht, Bestellungen, Theke, Küche, Temperaturen, Lieferung) stehen in der Gruppe „Betrieb“ oben.

### Seitenmuster (v2)

Gemeinsame Bausteine der v2-Seiten, in `apps/admin/src/ui/` und `ui/components.css`; Seiten bauen sie zusammen statt eigene Varianten:

- **Seitenkopf** (`PageHeader`): Titel, gedämpfte Zeile, Aktionen rechts (die eine Primäraktion zuletzt). Auf Detailseiten führt `back` als kleiner Link über dem Titel zurück („← Integrationen“).
- **Abschnittskopf** (`.section-head`): Gruppentitel innerhalb einer Seite mit optionaler gedämpfter Zeile (z. B. „Werbe-Tracking · Lädt im Shop nur nach Einwilligung“).
- **Spalten** (`.page-split`, schmale Seitenspalte `.page-split-narrow`; `.page-stack` stapelt Karten): Hauptspalte und Seitenspalte von 400 bzw. 320 px, unter 1000 px einspaltig.
- **Karte mit Kopf** (`Panel` mit `.panel-card`): Kopf auf einer Haarlinie, Zeilen (`ListRow`) bis an den Rand, Fließtext in `.panel-body`.
- **Auswahlkarten** (`.radio-cards` / `.radio-card`): wenige Optionen als umrandete Karten mit Titel und Erklärung, echte Radio-Eingaben; die gewählte im Akzent.
- **Team:** Seitenkopf mit „Einladen“ (Dialog mit E-Mail und Rolle als Auswahlkarten), die Mitglieder als `DataTable` (Rolle, seit, Entfernen in den Zeilenaktionen), darunter offene Einladungen und Protokoll; rechts die Rollen.
- **Rechtstexte:** Seitenkopf, Go-live-Hinweis, links die vier Texte der gewählten Quelle mit Status, rechts die Quelle als Auswahlkarten (bei der IT-Recht Kanzlei mit Token-Aktionen, darunter die Einrichtungsschritte). Manuelle Texte öffnen im rechten Panel.
- **Treueprogramm:** Seitenkopf mit „+ Stempelkarte“, Kennzahlen (aktive Karten, eingelöste Prämien, Treuekosten je Monat, Einlösequote), links die Stempelkarten mit Kostenvorschau, rechts Planwerte und Zählregeln; eine Karte öffnet im rechten Panel.
- **Küche, Lieferung, Theke:** derselbe Seitenkopf im Betriebsmodus (offene Anzahl bzw. letzter Verkauf als Zeile, die Verbindung rechts).
- **HelloCash** (Integrationen): Unterstrich-Tabs Abgleich, Artikel (mit Anzahl der Abweichungen), Belege, Verlauf, Verbindung.

### Seiten

- **Übersicht:** Seitenkopf mit Gruß („Guten Tag, Deniz“; der Vorname nur, wenn die Anmelde-E-Mail ihn klar enthält, z. B. `deniz.kaya@…`), Datum und Live-Zeile, rechts „Theke öffnen“ und „Bestellungen“. Darunter die Kennzahlen-Leiste: offene Bestellungen („n neu“ als Badge, „n in Zubereitung“), Umsatz heute (nur Inhaber, Admin und Service — inkl. offener Bar-/Kartenzahlungen an der Theke —, mit Trend gegenüber demselben Wochentag der Vorwoche bis zur selben Uhrzeit und Verlaufslinie nach Stunden), durchschnittliche Wartezeit der offenen Bestellungen (rot ab 20 Minuten) und Bestellungen heute nach Art. Links „Jetzt zu tun“: ein Eintrag je Bestellung mit farbiger Kante, „Nr. … annehmen“ (bzw. an Fahrer, zubereiten, übergeben, Zahlung prüfen/bestätigen), Alter und genau einem Knopf, der die Bestellung bzw. das Board öffnet (nur „Annehmen“ primär); nur Schritte, die die Rolle darf; Nummern wie auf den Boards (`docs/ORDER_NUMBERS.md`). Rechts daneben (400 px): solange der Shop nicht live gehen darf die Go-live-Checkliste (Rechtstexte, Allergene; verschwindet, wenn alles erledigt ist), für Inhaber und Admins das Chef-Briefing (`docs/CHEF_BRIEFING.md`), für andere Rollen das Agent-Briefing („Noch nicht aktiv“), „Umsatz nach Uhrzeit“ (Indigo-Balken, nur für Rollen mit Umsatz) und „Boards“ (Küche, Lieferung, Theke als Kacheln mit dem, was dort wartet). Karten mit Kopf auf Haarlinie: `Panel` mit `panel-card`, Inhalt in `.panel-body`.
- **Sortiment:** ein Seitenkopf „Sortiment“ mit „Import“ und „+ Produkt“, darunter Unterstrich-Tabs mit Anzahl (Produkte, Kategorien, Extras & Optionen, Menüs / Combos, Allergene & Zusatzstoffe, Kalkulation). Produkte als `DataTable`: Suche, Kategorie, Status (Alle, Im Shop, Ausverkauft), „Spalten“; „Im Shop“ als Schalter; Bearbeiten und „Mehr“ (Extras & Optionen, Listung, Ausverkauft, Löschen) je Zeile. Produkt, Extras, Optionsgruppen und Menüs öffnen das rechte Panel.
- **Marketing** (Aktionen & Coupons, Empfehlungen, Upselling, Statistiken, Prüfliste) und **Newsletter:** Seitenkopf, darunter die Kennzahlen als eine Leiste, dann Unterstrich-Tabs. Aktionen & Coupons: Tabs Alle, Aktionen, Coupons, Einlösungen, Guthaben, jeweils als `DataTable`; der Editor öffnet das rechte Panel. Empfehlungen: Tabs Zur Prüfung (als `ReviewCard`), Alle Empfehlungen, Abgelehnte Registrierungen, Einstellungen. Upselling: die vier Schritte im Shop als Spalten, je Regel eine kleine Karte mit Schalter und Zahlen; Hauptschalter im Seitenkopf. Statistiken: Zeitraum im Seitenkopf. Prüfliste: Filter mit Zählern und der Schalter „Gleichen Anschluss prüfen“ in einer Zeile, Fälle als `ReviewCard`, Erklärung hinter „So funktioniert’s“. Newsletter: Tabs Adressen und Anmeldung im Shop.
- **Belege:** Seitenkopf mit Einstellungen (Zahnrad), „Scannen“ und „Hochladen“; Filter mit Zählern, rechts daneben die Weiterleitungsadresse und „Nächster Upload sensibel“; Liste und Detail nebeneinander ab 900 px.
- **Einstellungen:** `SubNav` mit Betrieb, Logo und Icon, Öffnungszeiten, Lieferung, Alarm und Geräte, Missbrauchsschutz, Werbetexte; immer nur ein Abschnitt, der gewählte bleibt im Browser gemerkt.
- **Theke:** iPad-Kasse im Betriebsmodus (`docs/THEKE.md`).
- **Integrationen:** Seitenkopf, die Karten in zwei Gruppen („Betrieb und Zahlung“, „Werbe-Tracking“) mit Symbol, Status, Zweck und bei HelloCash dem Abgleich-Stand. Ein Klick auf die Karte öffnet die eigene Seite der Integration, deren Seitenkopf mit „← Integrationen“ zurückführt; Einstellungen erscheinen nie unter den Karten.
- **Bestellungen:** Seitenkopf „Bestellungen“ mit „Heute · n Bestellungen · Live“ und der Suche (Nr., Name oder Telefon) rechts; darunter der Status-Filter mit Anzahl (Offen, Neu – rot, In Arbeit, Fertig, Alle) und die Bestellart (Alle Arten, Abholung, Lieferung, Theke, Telefon); beide merkt sich das Gerät. Kompakte Zeilen (Nummer, Kunde, Summe; Status, Art, Uhrzeit, Alter, Zahlung), ab 900 px Breite (Desktop, iPad quer) mit dem Detail der gewählten Bestellung rechts daneben (Artikel, Notiz, Kunde, Zahlung, Aktionen; der nächste Schritt als breiter Hauptknopf), auf schmaleren Bildschirmen im rechten Panel. Bestellungen, die auf Annahme warten, tragen eine pulsierende Alarmkante. Ohne Treffer der leere Zustand mit „Alle anzeigen“.
- **Kunden:** Seitenkopf mit Anzahl, Kennzahlen (Kunden, Newsletter), dann die Kunden als `DataTable`: Suche (läuft mit Enter), Alle/Kundenkonten/Gäste, Newsletter-Status, Sortierung; Spalten Kunde (Kürzel, Name, Kontakt), Bestellungen, Umsatz, Zuletzt, Newsletter; „Mehr laden“ in der Fußzeile. Eine Zeile öffnet den Kunden im rechten Panel (Bestellungen, Umsatz, Ø Wert, Kontakt, erste und letzte Bestellung, Newsletter). Auf dem Handy Karten.

---

## Tenant Branding / CI-Konfiguration

Die Köfteman-CI darf nicht dauerhaft hartcodiert bleiben.

Im Admin, in der Küche und in der Lieferung gibt es keine mandantenseitig konfigurierbare Marke: keine Mandantenfarben und keine Mandanten-Schrift aus den Tenant-Einstellungen. Die Flächen nutzen die Admin-Tokens (Abschnitt „Admin“), inkl. der fest hinterlegten Plattform-Akzente Indigo/Logo-Rot; Mandantenfarben dort aus den Einstellungen zu lesen bleibt der dort genannte Folgeschritt. Der Mandant erscheint heute nur oben links in der Seitenleiste und in der Handy-Schublade: sein Logo frei, ohne Kachel, in seinen eigenen Proportionen (ohne Logo eine Kachel mit seinem Anfangsbuchstaben auf Logo-Rot und daneben sein Name). Das Logo lädt der Betrieb unter Einstellungen → Logo hoch (docs/MANDANTEN_LOGO.md). Das Icon des Betriebs (Browser-Tab, Home-Bildschirm, im Shop auch Manifest) gilt für Shop und Admin gleichermaßen und wird unter Einstellungen → Icon hochgeladen (docs/MANDANTEN_ICON.md); ohne Icon zeigen beide ein neutrales Plattform-Icon. Die folgende Konfiguration betrifft die Oberflächen der Endkunden.

Langfristig soll jeder Tenant im Admin mindestens konfigurieren können:

- Logo
- Primärfarbe / Ink
- Hintergrundfarbe
- Akzentfarbe
- sekundäre / muted Farbe
- bevorzugte Typografie bzw. Font-Stack
- Button-Stil
- ggf. Radius / Formensprache
- Favicon (umgesetzt: docs/MANDANTEN_ICON.md)
- E-Mail-Branding

Diese Werte sollen zentral pro Tenant gespeichert und von Ordering, Checkout, Success Page und Kundenkonto konsumiert werden. Admin, Küche und Lieferung übernehmen davon heute nur Logo und Icon; Markenfarben dort folgen dem Folgeschritt im Abschnitt „Admin“.

Empfohlen ist ein Tenant-Theme-Modell mit CSS Custom Properties / Design Tokens statt tenant-spezifischem CSS-Forking.

Beispielhafte Tokens:

```css
--brand-ink
--brand-paper
--brand-accent
--brand-muted
--brand-line
--brand-success
--brand-warning
--brand-danger
--brand-radius
--brand-font-family
```

Köfteman-Werte dienen als Default und Referenzimplementierung.

---

## Wichtige Architekturregel

Branding und UI dürfen tenant-spezifisch sein, Business-Logik nicht.

Checkout, Orders, Payments, Kitchen, Delivery und Admin verwenden dieselbe zentrale Business-Logik. Die Tenant-CI verändert nur Darstellung und Branding.

---

## Verbindliche Regel für neue Frontend-Arbeit

Vor neuen UI-Komponenten zuerst prüfen:

1. Passt die Oberfläche zur bestehenden Köfteman-Homepage (Endkunden) bzw. zum Admin-Design-System (Admin, Küche, Lieferung)?
2. Werden vorhandene Design Tokens / Muster wiederverwendet?
3. Funktioniert sie mobil und touchfreundlich?
4. Kann sie später über Tenant-Branding angepasst werden (Endkunden), bzw. nutzt sie nur die Admin-Tokens (Admin)?
5. Wirkt sie wie Teil derselben Plattform und nicht wie ein externes Template?

Die Homepage / Storefront bleibt für Köfteman die wichtigste visuelle Referenz.
