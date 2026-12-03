# Produktvideos (Admin und Shop)

Jedes Produkt kann **ein kurzes Video** haben. Der Betrieb nimmt es mit dem Handy direkt im Admin auf oder lädt eine Videodatei hoch. Das Video kommt in die **Mediathek** neben die Fotos (`docs/PRODUKTFOTOS.md`) und kann dort einem oder mehreren Produkten zugewiesen werden. Der Shop zeigt es im Produkt- bzw. Menü-Fenster: unter dem Foto als kleine Vorschau zum Antippen, ohne Foto mit einer Play-Taste.

Teil der Produkt-Medien nach den Produktfotos (#122: Bucket `product-images`, Mediathek, Foto im Produkt, Fotos im Shop).

Nicht dabei: Umwandeln der Videos auf dem Server (Transcoding), Zuschneiden oder Kürzen im Admin, Ton im Shop von selbst, ein Banner-Generator.

Migration: `supabase/migrations/202611011401_product_videos.sql`. Tests: `supabase/tests/product_videos/run.sh` (SQL: Bucket, Dateinamen, Storage-Policies, Videos in der Mediathek, RPCs, Sperre der Videospalten, Foto und Video getrennt, Löschen, was der Shop liest), `apps/admin/tests/product-videos.test.mjs` (Dateiprüfung, Speichern), `apps/ordering/tests/shop-menus.test.mjs` (Anzeige im Shop).

## Aufnehmen und hochladen (Admin)

Inhaber und Admins eines aktiven Betriebs; andere Mitglieder sehen die Videos in der Mediathek nur an.

**Im Produkt:** Sortiment → Produkte → Produkt bearbeiten (Seitenleiste rechts) → **Video**:

- **Video aufnehmen:** Auf Handy und Tablet öffnet sich die Kamera des Geräts im Videomodus (Rückkamera); am Computer die Dateiauswahl.
- **Video hochladen:** MP4, WebM oder MOV (iPhone), höchstens **50 MB** und **60 Sekunden** (ein paar Bilder über 60 s werden toleriert). Der Admin liest die Länge im Browser, bevor etwas hochgeladen wird, und nimmt ein Standbild (etwa ein Drittel ins Video, höchstens nach 1 s) als **Vorschaubild** auf: höchstens 1280 px an der langen Seite, WebP, sonst JPEG. Das Video selbst wird so gespeichert, wie es aufgenommen wurde.
- **Aus Mediathek:** ein vorhandenes Video wählen.
- **Video entfernen** (das Video bleibt in der Mediathek), **Gespeichertes Video behalten** bzw. **Verwerfen**.
- Änderungen am Video werden erst mit „Speichern“ des Produkts übernommen. Ein neues Video kommt dabei zuerst in die Mediathek und bleibt dort, auch wenn das Zuweisen danach scheitert; „Speichern“ nutzt beim erneuten Versuch denselben Mediathek-Eintrag.

**Kurzanleitung** („So gelingt das Produktvideo“): kurz (ideal 5 bis 15 s, der Shop spielt ohne Ton), ruhig halten, Tageslicht, kein Gegenlicht; hochkant oder quer. Am iPhone unter Einstellungen → Kamera → Formate **„Maximale Kompatibilität“** wählen: dann nimmt es H.264 auf, das jeder Browser abspielt (HEVC spielen nicht alle Browser ab, und ohne Transcoding bleibt das Video, wie es ist).

**Mediathek:** Sortiment → **Mediathek** zeigt Fotos und Videos zusammen, neueste zuerst; Videos mit ihrem Vorschaubild und dem Hinweis **„▶ Video · 0:15“**.

- **Video aufnehmen / Video hochladen** wie oben; danach ein Produkt wählen („Speichern und zuweisen“) oder nur „In Mediathek speichern“.
- **Produkt zuweisen:** Produkt wählen, „Zuweisen“. Ein vorhandenes Video des Produkts wird ersetzt.
- **Lösen:** ein Produkt wählen, das das Video nicht mehr zeigen soll (bei nur einem Produkt ist es vorgewählt), „Lösen“.
- **Löschen:** nur Videos, die kein Produkt verwendet (sonst ist der Knopf gesperrt); mit Rückfrage. Solange oben ein Foto oder Video zum Zuweisen offen ist, sind die Knöpfe der Liste gesperrt.

Vor jedem Hochladen löscht der Admin Dateien, die weder die Mediathek noch ein Produkt verwendet und die älter als eine Stunde sind. Würde das Hochladen die Grenze von 200 Dateien überschreiten, löscht er vorher alle unbenutzten Dateien.

## Im Shop

- **Produktkarte und Menükarte:** eine kleine Play-Plakette auf dem Bild (für Screenreader „mit Video“). Das Bild bleibt immer das Bild des Produkts: das Foto aus der Mediathek, sonst die Bild-URL (bei Menüs der Banner); nur ohne beides zeigt die Karte das Vorschaubild des Videos, sonst den leeren Bildplatz.
- **Produktfenster mit Foto und Video:** oben das Foto (bzw. die Bild-URL), darunter eine kleine Vorschau des Videos (sein Vorschaubild mit Play-Symbol, „Video von … abspielen (ohne Ton)“). Ein Tippen darauf tauscht die beiden: oben läuft das Video **stumm, im Fenster** (`playsinline`), mit Bedienleiste – Ton nur, wenn der Gast ihn selbst einschaltet –, unten liegt jetzt das Foto als kleine Vorschau („Foto von … anzeigen“). Ein Tippen auf das Foto holt es wieder nach oben und beendet das Video; so lässt sich beliebig hin und her wechseln. Nichts spielt von selbst.
- **Produktfenster nur mit Video:** oben das Vorschaubild mit einer runden Play-Taste („Video von … abspielen (ohne Ton)“); erst ein Tippen startet das Video an derselben Stelle (stumm, im Fenster, mit Bedienleiste).
- Bei „Bewegung reduzieren“ im System läuft ein gestartetes Video einmal statt in Schleife, und die Play-Symbole bewegen sich beim Überfahren nicht.
- **Menü-Fenster (Combos):** genauso – mit Banner oder Foto oben und dem Video als Vorschau darunter, ohne beides das Vorschaubild mit Play-Taste.

## Speicherung

- `product_media` (Mediathek) hat jetzt `kind` `image` oder `video`. Ein Video: `path` (das Video im Bucket `product-videos`), `poster_path` (das Vorschaubild, gleicher Bucket), `duration_ms` (1 ms bis 60 s), `width`, `height`; `thumb_path` bleibt leer. Fotos haben `poster_path` und `duration_ms` leer. Die Prüfung `product_media_path_check` erzwingt das je Art.
- `products`: `video_media_id` (Video der Mediathek, Fremdschlüssel – ein verwendetes Video lässt sich nicht löschen), `video_path` und `video_poster_path` (Kopien der Dateinamen des Mediathek-Eintrags, damit der Shop sie wie die Fotoausschnitte ohne Zugriff auf die Mediathek liest), `video_updated_at`. Alle leer oder alle gesetzt (`products_video_check`).
- Der Trigger `products_media_kinds_check` sorgt dafür, dass `image_media_id` nur auf ein Foto und `video_media_id` nur auf ein Video zeigt (und `video_path`/`video_poster_path` genau dessen Dateien sind), auch für `service_role`.
- Storage-Bucket `product-videos`, Ordner des Betriebs: `<tenant_id>/<uuid>.<mp4|webm|mov>` (Video) und `<tenant_id>/<uuid>-poster.<jpg|webp>` (Vorschaubild, gleiche uuid). Nichts wird überschrieben.

## Zugriff

Der Bucket `product-videos` ist **öffentlich** wie `product-images`: ein Produktvideo ist Shop-Inhalt. Die Dateinamen sind nicht zu erraten. Gespeichert werden Videos als MP4, WebM oder QuickTime bis 50 MB und Vorschaubilder als JPEG oder WebP bis 5 MB.

| Wer | Darf |
|---|---|
| alle (Gäste, Kunden) | Videos und Vorschaubilder laden; `products` liefert `video_path` und `video_poster_path` (wie Name und Preis) |
| jedes Mitglied des Betriebs | die Mediathek lesen, den Ordner des Betriebs auflisten, die Videospalten der Produkte lesen |
| Inhaber und Admins eines aktiven Betriebs | Dateien in den eigenen Ordner hochladen (höchstens 200), Videos in die Mediathek aufnehmen, Produktvideos setzen und entfernen, unbenutzte Videos und Dateien löschen |
| alle anderen (andere Betriebe, Personal, Küche, Fahrer) | nichts ändern |

Durchgesetzt in Postgres: Storage-Policies auf `storage.objects` (`product_videos_member_select`, `product_videos_manager_insert`, `product_videos_manager_delete`), der Bucket (Typen, 50 MB), RLS auf `product_media` (nur lesen), Prüfungen, Fremdschlüssel und Trigger auf `products`, die RPCs und der Trigger `products_guard_video_columns`: Mitglieder schreiben die Videospalten nie direkt, nur über `set_product_video_v1`.

## Schnittstellen (Admin, API und KI nutzen dieselben)

| Vorgang | Schnittstelle | Wer |
|---|---|---|
| Mediathek lesen | `product_media` (`select id, kind, path, thumb_path, poster_path, duration_ms, width, height, created_at`) | jedes Mitglied |
| Dateien hochladen | Storage `POST /storage/v1/object/product-videos/<tenant_id>/<uuid>.(mp4/webm/mov)` und `…/<uuid>-poster.(jpg/webp)` mit dem Token des Mitglieds, ohne Überschreiben | Inhaber/Admin |
| Video in die Mediathek | `rpc/add_product_video_v1(p_tenant_id, p_path, p_poster_path, p_width, p_height, p_duration_ms, p_source)` → `{id, kind: "video", path, thumbPath: null, posterPath, durationMs, width, height, createdAt, createdBy}`; dasselbe Video noch einmal gibt den Eintrag zurück | Inhaber/Admin |
| Video eines Produkts setzen | `rpc/set_product_video_v1(p_tenant_id, p_product_id, p_media_id, p_source)` → `{productId, video: {mediaId, path, posterPath}, updatedAt}` | Inhaber/Admin |
| Video eines Produkts entfernen | `rpc/set_product_video_v1(p_tenant_id, p_product_id, null, p_source)` | Inhaber/Admin |
| Foto oder Video aus der Mediathek löschen | `rpc/delete_product_media_v1(p_tenant_id, p_media_id, p_source)` → `{id, kind, bucket, deleted: [Dateien]}`, danach die Dateien in diesem Bucket löschen | Inhaber/Admin |

Dasselbe Video noch einmal zu setzen ändert nichts. Fehler: `42501` ohne Berechtigung oder bei gesperrtem Betrieb, `P0002` wenn das Produkt (beim Löschen: der Eintrag) nicht zum Betrieb gehört, `23503` beim Löschen eines verwendeten Videos, `22023` bei ungültigem Namen, fehlender Datei, falschem Typ, Datei über 50 MB (Vorschaubild über 5 MB), Länge über 60 s oder wenn `p_media_id` kein Video der Mediathek des Betriebs ist.

Jede Änderung landet im Audit-Log (`tenant_admin_audit_events`, Aktionen `product_media.added`, `product_media.deleted` mit der ID des Eintrags, `product.video_set`, `product.video_removed` mit der ID des Produkts; mit vorher/nachher, Rolle und Kanal).

## Einspielen

Die Migration vor dem Merge einspielen. Sie legt den Bucket `product-videos` an (oder setzt dessen Einstellungen zurück) und braucht das Storage-Schema des Supabase-Projekts. Das Storage-Upload-Limit des Supabase-Projekts muss mindestens 50 MB erlauben. Ohne die Migration lädt die Produktliste im Admin nicht (unbekannte Spalten); der Shop lädt die Produkte dann mit Fotos, aber ohne Videos (er fragt bei unbekannten Spalten noch einmal ohne sie).
