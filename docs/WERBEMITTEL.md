# Werbemittel (Bilder für Instagram/Facebook, Stories/Reels/TikTok und Google Ads)

Aus dem Banner eines Menüs („Coupon Foto“, `docs/MENU_BANNER.md`) zeichnet der Admin ein Paket Werbebilder: dieselbe freigegebene Vorlage (Logo, Titel, Inhalt, Preis-Kreis, Bildfläche mit den eigenen Produktfotos), nur in den Formaten der Plattformen. Es wird nichts automatisch gepostet und keine Plattform-Schnittstelle aufgerufen; der Inhaber lädt die Bilder selbst hoch.

Stand: Formate und Logo-Bilder, die Texte je Plattform aus festen Vorlagen mit der Hashtag-Liste des Betriebs (`docs/WERBETEXTE.md`), die Seite Marketing → Werbemittel mit Freigabe und der ZIP-Download, dazu der Bereich Social Media (Profil-, Titelbilder und Vorlagen für Instagram, Facebook und TikTok). Später und getrennt: Umformulieren der Texte mit KI über Usta, Ablage in Google Drive über Usta, Video.

## Immer Papier (Inhaber, 04.11.2026)

„du machst bitte unsere insta posts hintergrund immer in unserem beige auch alle anderen werbemittel erst mal beige unser beige“. Darum:

- Jedes Werbebild hat den Hintergrund **Papier `#fbf1dc`**, das Logo steht direkt darauf (ohne Schild), der Titel ist **Rot `#d92423`**, der Preis-Kreis rot mit Papier-Schrift, der Inhalt in Tinte; dazu der dünne Tinte-Rand der Papier-Variante.
- **Keine Farbfolge:** Die Farbe des Banners (Rot, Lila, Papier) und ein altes Banner im Layout „Coupon Rot“ spielen für die Werbebilder keine Rolle; zwei Menüs bekommen dieselbe Farbe.
- Die Menü-Banner im Shop behalten ihre Farbfolge Rot → Lila → Papier (`docs/MENU_BANNER.md`). Auch das „Quadrat herunterladen“ im Banner-Editor bleibt in der Farbe des Banners.

## Formate und Schutzzonen

Logo, Titel, Inhalt, „Gültig bis“ und der Preis-Kreis stehen immer innerhalb der Schutzzone der Plattform (und mindestens innerhalb des eigenen Rands der Vorlage, 6u bzw. 5,5u für den Kreis). Nur die Bildfläche mit den Fotos darf unter die Bedienelemente der Plattform laufen. Der Titel wird kleiner, bis der Textblock über dem Preis-Kreis endet (wie beim Banner).

| Werbebild | Größe | Frei gehalten (Schutzzone) | Grundlage |
|---|---|---|---|
| Meta Feed 1:1 (Instagram/Facebook) | 1080 × 1080 px | – (Rand der Vorlage) | dasselbe Bild wie das Quadrat des Banner-Editors, aber auf Papier |
| Meta Feed 4:5 | 1440 × 1800 px | – (Rand der Vorlage) | Metas aktuelle Empfehlung für 4:5 |
| Stories, Reels, TikTok 9:16 | 1080 × 1920 px | oben 14 % (269 px), **unten 35 % (672 px)**, links 6 %, rechts 140 px | Reels 14 % oben / 35 % unten / 6 % seitlich; TikTok-Aktionsspalte rechts. Unten steht nur das Foto, nie Text, Logo oder Preis |
| Google Ads 1,91:1 | 1200 × 628 px | außen 10 % je Seite (Inhalt in der Mitte 80 %) | Google Performance Max: „Put your content in the center 80% of the image“ |
| Google Ads 1:1 | 1200 × 1200 px | außen 10 % je Seite | ebenso |
| Google Ads 4:5 | 960 × 1200 px | außen 10 % je Seite | ebenso |
| Logo 1:1 | 1200 × 1200 px | außen 10 % je Seite | nur die Figur (siehe unten) |
| Logo 4:1 | 1200 × 300 px | außen 10 % je Seite | das Schriftlogo |

TikTok veröffentlicht seine Zonen nur als Vorlagen im Ads Manager; die 140 px rechts und die 35 % unten sind vorsichtig gewählt. Vor der ersten TikTok-Kampagne einmal mit der Vorlage des Ads Managers prüfen.

**Maßeinheit:** Die Vorlage rechnet in u = 1 % der kürzeren Seite. Bei 16:9, 4:3 und 1:1 ist das wie bisher die Höhe, die Menü-Banner bleiben also pixelgenau gleich; bei den Hochformaten ist es die Breite, so behalten Logo, Titel und Kreis ihre Größe im Verhältnis zur Breite. Die Schutzzone eines Formats steht als `inset` (u von jeder Kante) in `PHOTO_FRAME`; `formatSafeArea(format)` gibt sie in px zurück (für die spätere Vorschau mit eingeblendeter Zone).

## Logo-Bilder

- Beide auf Papier und deckend (Google zeichnet ein transparentes Logo auf Weiß), in der Mitte 80 %, in eigenen Proportionen.
- **Logo 4:1:** das Logo des Betriebs (Einstellungen › Logo, `docs/MANDANTEN_LOGO.md`), so breit wie die Mitte erlaubt.
- **Logo 1:1: nur die Figur** (Inhaber, 04.11.2026). Eine eigene Datei nur mit der Köfteman-Figur gibt es noch nicht: das Logo von Köfteman ist ein Schriftlogo, in dem die Figur links steht, und es enthält nur ein Rasterbild von 900 × 155 px; ein Ausschnitt daraus wäre für 1200 × 1200 zu unscharf. Darum gibt es dafür einen eigenen Platz: die **Bildmarke** (`mark`), ein quadratisches oder fast quadratisches Bild nur mit der Figur. `composeLogoAsset('logoSquare', {logoAspect, markAspect})` zeichnet die Bildmarke, sobald es eine gibt (Zeichen-Operation `mark`, das Bild kommt als `images.mark` bzw. als `mark` an `renderLogoAsset`); ohne Bildmarke steht dort vorerst das Schriftlogo (höchstens halb so hoch wie die Mitte). Die Seite Marketing → Werbemittel hat noch keine Bildmarke und zeichnet das Logo 1:1 vorerst mit dem Schriftlogo (die Seite und `LIESMICH.txt` sagen das). Woher die Bildmarke kommt (eigener Upload „Bildmarke“ unter Einstellungen › Logo oder das Icon des Betriebs aus `docs/MANDANTEN_ICON.md`, falls es die Figur ohne Fläche zeigt), ist noch offen; eine Vektor-Datei oder ein Bild von mindestens 1000 px macht beide Logo-Bilder scharf.

## Dateien

Alle Werbebilder werden als **PNG** gespeichert, nie als WebP: Google Ads nimmt nur JPG und PNG, und PNG hält das flache Papier und die Schrift scharf. Die Bilder liegen weit unter Googles 5120 KB (gemessen mit Platzhalterfotos: 90–460 KB). Das Banner im Shop bleibt WebP (sonst JPEG).

## Seite Marketing → Werbemittel

Nur Inhaber und Admins (Ansicht `adAssets`, in der Seitenleiste unter Marketing nach „Banner“).

- **Menüliste** in der Reihenfolge des Shops, je Menü der Stand: „Kein Banner“ bzw. „Banner ist ein eigenes Bild“ (Werbemittel entstehen nur aus einem Banner aus Produktfotos; „Erst Banner anlegen“ öffnet Marketing → Banner), „Kein Shop-Preis“, „Noch nicht freigegeben“, „Entwurf“, „Freigegeben“ (mit Datum) oder „Veraltet“.
- **Paket eines Menüs:** Quelle ist das gespeicherte Banner (Titel, Fotos, „Gültig bis“, Ersparnis-Schalter, KI-Bild) und der heutige Shop-Preis des Menüs (`get_menu_offers_v1`); geschätzt wird kein Preis. Die acht Bilder stehen als Vorschau auf Papier, genau so gezeichnet wie die Dateien; „Schutzzonen zeigen“ blendet den Bereich ein, in dem Logo, Texte und Preis stehen.
- **Texte** aus den festen Vorlagen (`docs/WERBETEXTE.md`), jedes Feld änderbar, mit Zähler „Zeichen / Grenze“ (rot über der Grenze). Solange `checkAdCopy` etwas findet, lässt sich nichts speichern oder freigeben. „Aus Vorlage neu erzeugen“ setzt alle Texte zurück.
- **„Entwurf speichern“** und **„Freigeben“**, danach **„ZIP herunterladen“**. Heruntergeladen wird nur ein freigegebenes Paket, das noch zum Menü passt, und nur mit dem Logo des Betriebs.

## Social Media (Inhaber, 05.11.2026)

„ich habe weder insta noch facebook. ich möchte alles anlegen auf insta kommt das männchen als prfilbild auf face auch. auf face machen wir das komplette logo als den banner oben. es soll alles mit unserem beige sein. und weiteres werbematerial für social media was wir brauchen legst du bitte in werbemittel als social media unter ordner assets an in dem die ordner insta facebook und tiktok sind.“

Unter der Menü-Liste der Seite Marketing → Werbemittel steht der Bereich **Social Media** mit dem Ordner `assets` und darin `insta`, `facebook` und `tiktok`. Jedes Bild hat eine Vorschau, einen eigenen PNG-Download, und „ZIP herunterladen“ lädt alles als `Social-Media_assets.zip`. Keine Freigabe und nichts in der Datenbank: die Bilder enthalten weder Preise noch Texte, nur das Logo des Betriebs (Einstellungen › Logo), und werden wie die Werbebilder im Browser gezeichnet. Ohne Logo gibt es keine Bilder. Hintergrund überall Papier `#fbf1dc` (`PAPER` in `menuBannerCompose.ts`, im Design-System „Papier“, `docs/DESIGN_SYSTEM.md`). Nichts wird dazugezeichnet, keine Fotos, keine Texte oder Angebote, nichts wird gepostet.

| Datei (in `assets/`) | Größe | Inhalt | Frei gehalten |
|---|---|---|---|
| `insta/profilbild_1080x1080.png` | 1080 × 1080 px | die Figur aus dem Logo, mittig | rund zugeschnitten: die Diagonale der Figur höchstens 80 % des Kreises |
| `insta/post-vorlage_1080x1350.png` | 1080 × 1350 px | leere Vorlage: Tinte-Rand, Logo oben links wie im Werbebild Meta 4:5 | – |
| `insta/story-vorlage_1080x1920.png` | 1080 × 1920 px | leere Vorlage: Tinte-Rand, Logo oben links wie im Werbebild 9:16 | die Zone der Stories/Reels/TikTok (oben 270, unten 675, links 65, rechts 140 px) |
| `facebook/profilbild_1080x1080.png` | 1080 × 1080 px | wie Instagram | wie Instagram |
| `facebook/titelbild_1640x624.png` | 1640 × 624 px | das komplette Logo, mittig | das Handy zeigt nur die mittleren 1175 px; das Logo steht in deren mittleren 80 % (940 px breit) und in der mittleren Höhe |
| `tiktok/profilbild_1080x1080.png` | 1080 × 1080 px | wie Instagram | wie Instagram |
| `tiktok/video-cover_1080x1920.png` | 1080 × 1920 px | wie die Story-Vorlage | wie die Story-Vorlage |

`assets/LIESMICH.txt` im ZIP nennt jede Datei mit Größe und Zone.

**Die Figur:** Eine eigene Datei nur mit der Figur gibt es weiter nicht (oben, Logo-Bilder). Für die Profilbilder schneidet `loadLogoMark` die Figur aus dem Logo selbst aus: `logoFigure` sucht in den Pixeln des Logos (Deckkraft über 24) die zusammenhängenden Teile, fasst sie zu Spalten-Gruppen zusammen und nimmt die erste Gruppe, wenn daneben Schrift steht, sie mindestens 1,15-mal so hoch wie die Schrift ist, höchstens 45 % der Breite hat und etwa quadratisch ist. Beim Logo von Köfteman ist das die Figur mit Umhang (177 × 155 px des 900 × 155-Bildes). Das Logo wird dafür in seiner eigenen Größe gelesen, ein SVG ohne eigene Größe 1200 px breit. Weil das Logo nur 155 px hoch ist, wird die Figur für das Profilbild vergrößert und ist bei 1080 px etwas weich; Instagram, Facebook und TikTok zeigen Profilbilder aber nur bis etwa 320 px. Ein größeres Logo (Vektor oder ab 1000 px Höhe der Figur) macht sie scharf. Findet die Suche keine Figur (reines Schriftlogo, Figur über der Schrift), zeigen die Profilbilder das ganze Logo, ebenfalls kreissicher; die Seite und `LIESMICH.txt` sagen das.

Code: `apps/admin/src/socialAssets.ts` (Dateien, Szenen, Zonen, Figur, LIESMICH), `composeAdFrame` in `menuBannerCompose.ts` (der leere Rahmen eines Werbebilds, dieselbe Stelle für Rand und Logo wie `composeAdAsset`), der Bereich in `AdAssets.tsx`. Tests: `node --test tests/social-assets.test.mjs` (aus `apps/admin`) und der Social-Media-Test in `tests/ad-assets.test.mjs`.

## Freigabe

Tabelle `public.ad_asset_packs` (Migration `supabase/migrations/202611033001_ad_asset_packs.sql`), eine Zeile je Menü: der Schnappschuss der Banner-Komposition mit den eingezeichneten Preisen (`priceCents` = Shop-Preis beim Speichern, `singleCents` = „statt“-Summe oder `null`), der Inhalt (`lines`), die Texte (`texts`), `status` draft/approved, `approved_by`, `approved_at`. Die Bilder werden nicht gespeichert, sondern bei jedem Download aus dem Schnappschuss neu gezeichnet.

- Lesen: Inhaber und Admins des Betriebs (RLS). Schreiben nur über `save_ad_asset_pack_v1` (Entwurf) und `approve_ad_asset_pack_v1` (speichern und freigeben in einem Schritt, also genau das, was die Seite zeigt). Beide prüfen Rolle, das Banner (der Schnappschuss muss die gespeicherte Komposition sein, nur die Preise sind die heutigen), den Inhalt, jede Text-Grenze wie `checkAdCopy` und den **Preis**: weichen die eingezeichneten Preise vom heutigen Angebot des Menüs ab, lehnen sie ab (`price_changed`, dieselbe Regel wie beim Banner im Shop). Dieselben Inhalte noch einmal ändern nichts; jede Änderung wird protokolliert (`bundle.ad_pack_saved`, `bundle.ad_pack_approved`).
- **Usta darf nicht freigeben:** `approve_ad_asset_pack_v1` mit `p_source = 'ai'` wird abgelehnt (`ai_not_allowed`). Einen Entwurf darf Usta speichern (für das spätere Umformulieren); freigeben muss ihn der Inhaber oder ein Admin.
- **Veraltet:** Ändert sich danach der Shop-Preis (auch eine „statt“-Summe, die mit dem Ersparnis-Schalter des Pakets jetzt gezeigt würde), das Banner oder der Inhalt des Menüs, zeigt die Seite das Paket als „Veraltet“, erzeugt Bilder und Texte neu aus dem aktuellen Stand und verlangt eine neue Freigabe; bis dahin gibt es keinen Download.

## ZIP

Im Browser gebaut (`apps/admin/src/zipWriter.ts`, ohne Kompression, die PNGs sind schon komprimiert), Name nach dem Tag der Freigabe und dem Menünamen (klein, Umlaute ausgeschrieben):

```
Werbemittel_<JJJJ-MM-TT>_<menü>.zip
└─ Werbemittel_<JJJJ-MM-TT>_<menü>/
   ├─ LIESMICH.txt                              Inhalt, Größen, Schutzzonen, Preis bei der Freigabe
   ├─ meta/feed_1x1_1080x1080.png
   ├─ meta/feed_4x5_1440x1800.png
   ├─ stories-reels-tiktok/9x16_1080x1920.png
   ├─ google-ads/bild_1.91x1_1200x628.png
   ├─ google-ads/bild_1x1_1200x1200.png
   ├─ google-ads/bild_4x5_960x1200.png
   ├─ logo/logo_1x1_1200x1200.png
   ├─ logo/logo_4x1_1200x300.png
   └─ texte/texte.txt · texte/texte.json       jeder Text mit Zeichenzahl / Grenze, dazu der Alt-Text
```

## Code und Tests

Code: `apps/admin/src/menuBannerCompose.ts`; die Seite `apps/admin/src/AdAssets.tsx` mit `adPackModel.ts` (Schnappschuss, Veraltet, Dateinamen, LIESMICH und Texte) und `zipWriter.ts`.

- `AD_FORMATS`, `BANNER_SIZES`, `LOGO_FORMATS`, `LOGO_SIZES`: Formate und Größen.
- `composeAdAsset(design, format)`: die Szene eines Werbebilds, immer auf Papier. `composeBanner` lehnt die reinen Werbeformate ab, damit kein Werbebild in einer anderen Farbe entsteht.
- `composeLogoAsset(format, {logoAspect, markAspect})`: die Logo-Bilder.
- `renderAdImage` und `renderLogoAsset`: zeichnen und speichern als PNG; ein Werbebild, dessen Logo nicht geladen ist, wird nicht erzeugt.

Tests: `node --test apps/admin/tests/menu-ad-assets.test.mjs` (aus `apps/admin`: `node --test tests/menu-ad-assets.test.mjs`)

- Szene je Format gegen `apps/admin/tests/fixtures/menu-ad-scenes.json`; `UPDATE_SNAPSHOTS=1` schreibt sie neu.
- Immer Papier, egal welche Farbe oder welches Layout das Banner hat.
- Schutzzonen-Test: jeder Text, das Logo und der Preis-Kreis liegen in der Zone der Plattform. Die Zonen stehen im Test unabhängig vom Code in px.
- Titel mit Umlauten und Cedillen (KÖFTE / MENÜ / ÄRGER, ÇİĞ ŞİŞ): Punkte und Akzente frei von der Zeile darüber und vom Logo.
- Logo-Bilder.
- PNG statt WebP.

Die Banner-Tests (`menu-banner-compose.test.mjs`, `menu-banner.test.mjs`) laufen unverändert; ihre Szenen beweisen, dass die Menü-Banner gleich bleiben.

Seite, Paket und ZIP: `node --test tests/ad-assets.test.mjs` (aus `apps/admin`; ZIP mit einem eigenen Leser und der CRC-32 von zlib geprüft, die Seite in jsdom). Freigabe in der Datenbank: `supabase/tests/ad_asset_packs/run.sh` (SQL, braucht Docker).

Die Werbebilder werden im Browser gezeichnet und nicht gespeichert; gespeichert wird nur die Freigabe (oben).
