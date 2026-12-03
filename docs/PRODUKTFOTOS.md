# Produktfotos und Mediathek (Admin und Shop)

Der Betrieb fotografiert seine Produkte selbst – mit dem Handy direkt im Admin – oder lädt ein Foto hoch. Jedes Foto kommt in die **Mediathek** des Betriebs und kann dort einem oder mehreren Produkten zugewiesen werden. Pro Produkt wird das Foto zweimal zugeschnitten:

| Ausschnitt | Format | Gespeichert als | Wo er erscheint |
|---|---|---|---|
| Shop | 4:3 | 1200 × 900 px, dazu eine kleine Kopie 480 × 360 px | Produktkarte der Speisekarte (kleine Kopie, die große nur, wo der Bildschirm sie braucht) und Produktfenster im Shop; Menü-Fenster und Menükarte, wenn das Menü kein Banner hat; kleine Kopie bei einer Auswahl in Menü-Slot oder Optionsgruppe, die für ein Produkt steht und keinen quadratischen Ausschnitt mitbringt, und beim Upselling-Vorschlag (vor der Bild-URL) |
| Kachel | 1:1 | 800 × 800 px | Kacheln der Theke (als kleine Variante aus der Bildtransformation von Storage, `docs/THEKE.md` „Sortiment laden“) und Produktliste im Admin; Bild einer Option im Shop, an der Theke und an der Küchen-Theke (`docs/OPTION_RULES.md`, „Bilder der Optionen“; an der Theke ebenfalls als kleine Variante) |

**Ohne Foto** zeigt der Shop die Bild-URL des Produkts, sonst einen neutralen Platz mit dem Logo des Betriebs (keine Zeichnung); die Karte bleibt dieselbe wie bei jedem anderen Produkt, auch auf dem Handy (Inhaber 30.11.2026: „ja wie die anderen produkte auch wie immer“), `docs/DESIGN_SYSTEM.md`, „Shop v2“. Die Bild-URL bleibt im Produkt als Rückfall.

Nicht dabei: Freisteller (Hintergrund entfernen), ein neues Shop-Layout, KI. Den Banner-Generator, der Menü-Banner aus diesen Fotos zusammensetzt, beschreibt `docs/MENU_BANNER.md`; Produktvideos (eines pro Produkt, ebenfalls in der Mediathek) beschreibt `docs/PRODUKTVIDEOS.md`.

Migration: `supabase/migrations/202610311301_product_images.sql`. Tests: `supabase/tests/product_images/run.sh` (SQL: Bucket, Dateinamen, Storage-Policies, Mediathek, RPCs, Sperre der Bildspalten, was der Shop liest), `apps/admin/tests/product-photos.test.mjs` (Zuschnitt, Dateien, Speichern), `apps/admin/tests/edit-dialogs.test.mjs` (Foto im Produkt-Editor, Mediathek), `apps/ordering/tests/shop-menus.test.mjs` (Anzeige im Shop).

## Fotografieren und hochladen (Admin)

Inhaber und Admins eines aktiven Betriebs; Personal sieht im Produkt nur die Bild-URL und in der Mediathek nur die Fotos.

**Im Produkt:** Sortiment → Produkte → Produkt bearbeiten (Seitenleiste rechts) → **Foto**:

- **Foto aufnehmen:** Auf Handy und Tablet öffnet sich die Kamera des Geräts (Rückkamera). Am Computer mit Kamera erscheint das Kamerabild im Admin mit „Auslösen“; ohne Kamera öffnet sich die Dateiauswahl.
- **Datei hochladen:** jedes Bild, das der Browser öffnen kann (JPG, PNG, WebP, Handyfotos), bis 40 MB. Gespeichert wird höchstens 2400 px an der langen Seite (WebP, sonst JPEG, höchstens 5 MB); eine kleine Kopie (480 px) für die Mediathek kommt dazu.
- **Aus Mediathek:** ein vorhandenes Foto wählen.
- **Zuschnitt:** „Shop (4:3)“ und „Kachel (1:1)“ umschalten, im Rahmen das Foto ziehen, mit „Zoom“ vergrößern; „Ausfüllen“ setzt auf den größten Ausschnitt zurück (so startet ein neues Foto). Der Ausschnitt bleibt immer innerhalb des Fotos. „Zuschnitt übernehmen“ erzeugt die Bilder. Ein neues Foto gehört schon mit den mittigen Ausschnitten zum Produkt, sobald es geladen ist; „Speichern“ des Produkts, während das Foto noch lädt oder der Zuschnitt offen ist, wartet auf das Foto und übernimmt die Ausschnitte so, wie sie gerade zu sehen sind.
- **Zuschnitt ändern**, **Foto entfernen** (das Foto bleibt in der Mediathek), **Gespeichertes Foto behalten**.
- Änderungen am Foto werden erst mit „Speichern“ des Produkts übernommen; „Abbrechen“, ✕ und ein Klick daneben fragen vorher nach, auch solange ein neues Foto lädt oder der Zuschnitt offen ist. Unter dem Foto führt „Zur Mediathek“ zur Mediathek (bei ungespeicherten Änderungen erst speichern). Ein neues Foto kommt dabei zuerst in die Mediathek und bleibt dort, auch wenn das Zuweisen danach scheitert; das Fenster bleibt dann mit dem gespeicherten Produkt offen und „Speichern“ nutzt beim erneuten Versuch dasselbe Mediathek-Foto (legt keines erneut an).

**Kurzanleitung im Upload** („So gelingt das Produktfoto“, aufgeklappt solange es kein Foto gibt):

- **Licht:** Tageslicht, z. B. am Fenster, ohne Blitz. Keine direkte Sonne und kein Gegenlicht.
- **Hintergrund:** ruhig und aufgeräumt – heller Teller, Holzbrett oder einfarbige Fläche; nur das Produkt.
- **Winkel:** Gerichte schräg von oben (etwa 45°), flache Speisen direkt von oben, Getränke auf Augenhöhe.
- **Ausschnitt:** Produkt mittig und formatfüllend, rundherum etwas Rand für beide Ausschnitte.
- **Schärfe:** Linse abwischen, näher herangehen statt zoomen, aufs Produkt tippen, ruhig halten.

**Mediathek:** Sortiment → **Mediathek** (auf dem Handy die Reiterzeile nach links wischen; ein ausgeblendeter Rand zeigt weitere Reiter). Alle Fotos (und Videos, `docs/PRODUKTVIDEOS.md`) des Betriebs, neueste zuerst, mit Größe, Datum und den Produkten, die sie verwenden.

- **Foto aufnehmen / Datei hochladen** wie oben; danach ein Produkt wählen („Speichern und zuweisen“) oder nur „In Mediathek speichern“. Scheitert das Zuweisen nach einem neuen Foto, bleibt das Foto in der Mediathek und im Fenster; Speichern noch einmal weist es zu, ohne ein zweites anzulegen. Nach dem Zuweisen (Erfolg oder Fehler) aktualisiert die Liste, welche Produkte das Foto verwenden – der Löschen-Knopf folgt derselben Verwendung.
- **Produkt zuweisen:** Produkt wählen, beide Ausschnitte festlegen, „Zuweisen“. Ein vorhandenes Foto des Produkts wird ersetzt; verwendet das Produkt schon dieses Foto, öffnen sich seine gespeicherten Ausschnitte.
- **Löschen:** nur Fotos, die kein Produkt verwendet (sonst ist der Knopf gesperrt); mit Rückfrage. Solange ein Foto oder Video im Fenster zum Zuweisen offen ist, sind Löschen und „Produkt zuweisen“ für alle Einträge gesperrt.

Vor jedem Hochladen löscht der Admin Dateien, die weder die Mediathek noch ein Produkt verwendet und die älter als eine Stunde sind; nach einer Änderung auch die ersetzten Ausschnitte. Würde das Hochladen die Grenze von 1000 Dateien überschreiten, löscht er vorher alle unbenutzten Dateien.

## Speicherung

- `product_media` (Mediathek): `id`, `tenant_id`, `kind` (`image`; `video` für Videos, `docs/PRODUKTVIDEOS.md`), `path` (das Foto), `thumb_path` (kleine Kopie, optional), `width`, `height` (Pixel des gespeicherten Fotos), `created_at`, `created_by`.
- `products`: `image_media_id` (Foto der Mediathek, Fremdschlüssel – ein verwendetes Foto lässt sich nicht löschen), `image_crops` (`{"square": {x, y, w, h}, "wide": {x, y, w, h}}` als Anteile an Breite und Höhe des Fotos, damit der Admin den Zuschnitt wieder öffnen kann), `image_square_path`, `image_wide_path`, `image_small_path` (die gezeichneten Dateien), `image_updated_at`. Alle leer (kein Foto) oder alle gesetzt; eine Prüfung (`products_image_check`) lässt nur Dateien des eigenen Betriebs mit der richtigen Endung und Ausschnitte innerhalb des Fotos zu. `image_url` bleibt unverändert der Rückfall.
- Storage-Bucket `product-images`, Ordner des Betriebs: `<tenant_id>/<uuid>.<ext>` (Foto), `<tenant_id>/<uuid>-thumb.<ext>` (Kopie, gleiche uuid), `<tenant_id>/<uuid2>-wide|square|small.<ext>` (Dateien eines Produkts). Ein neuer Zuschnitt ist immer ein neuer Satz Dateien; nichts wird überschrieben.

## Zugriff

Der Bucket `product-images` ist **öffentlich**: ein Produktfoto ist Shop-Inhalt wie Name und Preis, und der Shop lädt es für Gäste als normales Bild (`/storage/v1/object/public/product-images/<Pfad>`). Die Dateinamen sind nicht zu erraten. Gespeichert werden nur JPEG, PNG und WebP bis 5 MB.

| Wer | Darf |
|---|---|
| alle (Gäste, Kunden) | die Bilder laden; `products` liefert `image_wide_path` und `image_small_path` (wie Name und Preis) |
| jedes Mitglied des Betriebs | die Mediathek lesen, den Ordner des Betriebs auflisten, die Bildspalten der Produkte lesen |
| Inhaber und Admins eines aktiven Betriebs | Dateien in den eigenen Ordner hochladen (höchstens 1000), Fotos in die Mediathek aufnehmen, Produktfotos setzen und entfernen, unbenutzte Fotos und Dateien löschen |
| alle anderen (andere Betriebe, Personal, Küche, Fahrer) | nichts ändern |

Durchgesetzt in Postgres: Storage-Policies auf `storage.objects` (`product_images_member_select`, `product_images_manager_insert`, `product_images_manager_delete`), der Bucket (JPEG/PNG/WebP, 5 MB), RLS auf `product_media` (nur lesen), die Prüfung und der Fremdschlüssel auf `products`, die RPCs und der Trigger `products_image_columns_guard`: Mitglieder schreiben die Bildspalten nie direkt (auch nicht Inhaber beim normalen Speichern des Produkts), nur über `set_product_image_v1`. Keine Update-Policy auf Storage; Dateien, die die Mediathek oder ein Produkt verwendet, können nicht gelöscht werden.

## Schnittstellen (Admin, API und KI nutzen dieselben)

| Vorgang | Schnittstelle | Wer |
|---|---|---|
| Mediathek lesen | `product_media` (`select id, kind, path, thumb_path, width, height, created_at`; Fotos sind `kind = 'image'`) | jedes Mitglied |
| Dateien hochladen | Storage `POST /storage/v1/object/product-images/<tenant_id>/<uuid>.(jpg/png/webp)` (Foto), `…/<uuid>-thumb.…` (Kopie), `…/<uuid2>-wide.…`, `-square.…`, `-small.…` (Dateien eines Produkts) mit dem Token des Mitglieds, ohne Überschreiben | Inhaber/Admin |
| Foto in die Mediathek | `rpc/add_product_media_v1(p_tenant_id, p_path, p_thumb_path, p_width, p_height, p_source)` → `{id, kind, path, thumbPath, posterPath, durationMs, width, height, createdAt, createdBy}` (`posterPath` und `durationMs` sind bei Fotos leer); dasselbe Foto noch einmal gibt den Eintrag zurück | Inhaber/Admin |
| Foto eines Produkts setzen oder ändern | `rpc/set_product_image_v1(p_tenant_id, p_product_id, p_image, p_source)` mit `p_image = {mediaId, square, wide, small, crops: {square, wide}}` (die Dateien zeichnet der Client selbst; Ausschnitte 1:1 und 4:3 in Pixeln des Fotos) | Inhaber/Admin |
| Foto eines Produkts entfernen | `rpc/set_product_image_v1(p_tenant_id, p_product_id, null, p_source)` | Inhaber/Admin |
| Foto aus der Mediathek löschen | `rpc/delete_product_media_v1(p_tenant_id, p_media_id, p_source)` → `{id, kind, bucket, deleted: [Dateien]}`, danach die Dateien im genannten Bucket löschen | Inhaber/Admin |
| Unbenutzte Dateien löschen | Storage `DELETE /storage/v1/object/product-images` mit `{prefixes: [...]}` | Inhaber/Admin |

`set_product_image_v1` gibt `{productId, image, updatedAt, replaced}` zurück; `replaced` sind die Dateien des vorigen Fotos, die kein Produkt mehr verwendet und die jetzt gelöscht werden dürfen. Dasselbe Foto noch einmal zu setzen ändert nichts. Fehler: `42501` ohne Berechtigung oder bei gesperrtem Betrieb, `P0002` wenn das Produkt (beim Löschen: das Foto) nicht zum Betrieb gehört, `23503` beim Löschen eines verwendeten Fotos, `22023` bei ungültigem Foto, fehlender Datei, falschem Typ, Datei über 5 MB oder falschem Seitenverhältnis.

Jede Änderung landet im Audit-Log (`tenant_admin_audit_events`, Aktionen `product_media.added`, `product_media.deleted` mit der ID des Fotos, `product.image_set`, `product.image_removed` mit der ID des Produkts; mit vorher/nachher, Rolle und Kanal `admin_ui`, `api` oder `ai`).

## Einspielen

Die Migration vor dem Merge einspielen. Sie legt den Bucket `product-images` an (oder setzt dessen Einstellungen zurück) und braucht das Storage-Schema des Supabase-Projekts. Ohne sie lädt die Produktliste im Admin nicht (unbekannte Spalten); der Shop lädt die Produkte dann ohne Fotos (er fragt bei unbekannten Spalten noch einmal ohne sie). Bestehende Produkte bleiben ohne Foto und zeigen weiter ihre Bild-URL.
