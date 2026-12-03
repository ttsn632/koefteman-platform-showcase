# Logo des Betriebs (Admin, Küche, Lieferung)

Admin, Küche und Lieferung zeigen oben links das Logo des Betriebs frei, ohne Kachel oder Rahmen (im hellen Modus auch ohne Fläche), 28 px hoch in seinen eigenen Proportionen (ein breites Schriftlogo wird nie beschnitten); der Name steht dann nicht noch einmal daneben, er ist der Alternativtext des Logos. So in der Seitenleiste und in der Handy-Schublade; die eingeklappte Leiste zeigt das Logo verkleinert und zentriert. Ohne Logo (oder wenn es nicht geladen werden kann) steht eine Kachel mit dem Anfangsbuchstaben des Namens auf Logo-Rot, z. B. „K“, vor dem Namen (UX v2). Im Betriebsmenü steht vor jedem Betrieb diese Kachel. Markenfarben und -schrift im Admin: docs/DESIGN_SYSTEM.md, Abschnitt „Tenant Branding“. Der Shop zeigt dasselbe Logo oben links (docs/SHOP_DESIGN.md), die Menü-Banner zeichnen es oben links ein (docs/MENU_BANNER.md, „Coupon Foto“); das Icon für Browser-Tab und Home-Bildschirm beschreibt docs/MANDANTEN_ICON.md.

Migration: `supabase/migrations/202610201201_tenant_logo.sql`. Tests: `supabase/tests/tenant_logo/run.sh` (SQL sowie HTTP gegen die echte Storage-API und PostgREST), `apps/admin/tests/tenant-logo.test.mjs`.

## Quellen

Ein Logo hat genau eine Quelle:

| Quelle | Gespeichert in | Gesetzt mit |
|---|---|---|
| Hochgeladene Datei | privater Storage-Bucket `tenant-logos`, Datei `<tenant_id>/<uuid>.(png/jpg/webp)`; `tenants.logo_path` nennt sie | `set_tenant_logo_v1` |
| Adresse eines Bildes, das der Betrieb selbst veröffentlicht (z. B. das Logo seines Shops) | `tenants.logo_url` (nur `https://`, höchstens 500 Zeichen) | die Migration (nur Köfteman); `set_tenant_logo_url_v1` bleibt in der Datenbank, nur für die API, der Admin bietet keine Adresse an |
| keine | | `set_tenant_logo_v1(…, null)` oder `set_tenant_logo_url_v1(…, null)` |

**Bestehende Betriebe:** Die Migration setzt nur für Köfteman (Mandant `cafe0000-0000-4000-8000-00000000f00d`), sofern er beim Einspielen existiert und eine Shop-Domain hat, `logo_url = https://<domain>/images/logo.svg`. Das ist das Logo, das sein Shop heute zeigt (`apps/ordering/public/images/logo.svg`). Köfteman zeigt damit direkt nach dem Einspielen sein Shop-Logo im Admin, ohne Upload. Der Wert ist Mandantendaten wie jedes andere Logo und kann im Admin durch einen Upload ersetzt oder entfernt werden. Diese Datei ist das Köfteman-Logo und wird auf jeder Shop-Domain ausgeliefert; deshalb bekommt kein anderer Betrieb sie. Alle anderen Betriebe, bestehende wie später angelegte, starten ohne Logo und zeigen oben links ihren Namen.

Soll Köfteman statt der Adresse eine hochgeladene Kopie verwenden: die Datei `apps/ordering/public/images/logo.svg` (oder https://koefteman.de/images/logo.svg herunterladen) unter Einstellungen → Logo hochladen. Das SVG wird dabei als PNG gespeichert.

## Einrichtung (Admin)

Einstellungen → **Logo** (nur Inhaber und Admins eines aktiven Betriebs):

- **Logo hochladen:** PNG, JPG, WebP oder SVG. Ein SVG wird im Browser als Bild gezeichnet und als PNG gespeichert, Skripte darin laufen nie und der Bucket liefert nie eine SVG-Datei aus. Raster-Bilder über 512 KB werden verkleinert (höchstens 1600 × 512 px) und als WebP gespeichert. Gespeichert werden höchstens 512 KB.
- **Logo entfernen:** oben links stehen wieder die Kachel mit dem Anfangsbuchstaben und der Name.
- Die Vorschau zeigt das Logo (oder Kachel und Namen) so, wie die Seitenleiste es zeigt: ohne Fläche direkt auf der Seitenleiste. Am besten wirkt ein Logo mit transparentem Hintergrund; im dunklen Admin-Theme (Redesign Stufe 1) sollte es auch auf dunkler Fläche lesbar sein.

Ersetzte und liegen gebliebene Dateien löscht der Admin nach jeder Änderung aus dem Ordner des Betriebs.

## Zugriff

| Wer | Darf |
|---|---|
| jedes Mitglied des Betriebs (Inhaber, Admin, Service, Küche, Fahrer), auch wenn der Betrieb gesperrt ist | Logo lesen (`get_tenant_logo_v1`) und die Datei laden |
| Inhaber und Admins eines aktiven Betriebs | Dateien in den eigenen Ordner hochladen (höchstens 10 Dateien), Logo setzen, ersetzen, entfernen, nicht mehr verwendete Dateien löschen |
| Shop-Worker (Service-Rolle) | das aktuelle Logo eines aktiven Betriebs unter `/brand/logo` auf dessen Shop-Domain öffentlich ausliefern (docs/SHOP_DESIGN.md) |
| alle anderen (andere Betriebe, anonym) | nichts direkt in Datenbank oder Storage; ein gesetztes Logo ist über den Shop öffentlich |

Durchgesetzt in Postgres: Storage-Policies auf `storage.objects` (`tenant_logos_member_select`, `tenant_logos_manager_insert`, `tenant_logos_manager_delete`), der Bucket selbst (privat, nur PNG/JPEG/WebP, 512 KB) und die RPCs. Dateien werden nie überschrieben (keine Update-Policy); die Datei des aktuellen Logos kann nicht gelöscht werden. `tenants.logo_path` und `tenants.logo_url` sind für Mitglieder nicht direkt schreibbar.

## Schnittstellen (Admin, API und KI nutzen dieselben)

| Vorgang | Schnittstelle | Wer |
|---|---|---|
| Logo lesen | `rpc/get_tenant_logo_v1(p_tenant_id)` → `{source, path, url, mimeType, bytes, updatedAt, canEdit}` | jedes Mitglied |
| Datei hochladen | Storage `POST /storage/v1/object/tenant-logos/<tenant_id>/<uuid>.(png/jpg/webp)` mit dem Token des Mitglieds, `content-type` des Bildes, ohne Überschreiben | Inhaber/Admin |
| Hochgeladene Datei als Logo setzen | `rpc/set_tenant_logo_v1(p_tenant_id, p_path, p_source)` | Inhaber/Admin |
| Adresse als Logo setzen (nur API, nicht im Admin) | `rpc/set_tenant_logo_url_v1(p_tenant_id, p_url, p_source)` | Inhaber/Admin |
| Logo entfernen | `rpc/set_tenant_logo_v1(p_tenant_id, null, p_source)` | Inhaber/Admin |
| Datei laden | Storage `GET /storage/v1/object/authenticated/tenant-logos/<path>` | jedes Mitglied |
| Nicht mehr verwendete Datei löschen | Storage `DELETE /storage/v1/object/tenant-logos` mit `{prefixes: [...]}` | Inhaber/Admin |

Die Set-RPCs geben zusätzlich `replacedPath` zurück: die hochgeladene Datei, die nicht mehr das Logo ist und jetzt gelöscht werden darf (die Datenbank kann Storage-Dateien nicht selbst löschen). Fehler: `42501` ohne Berechtigung, `22023` bei ungültigem Pfad, fehlender oder zu großer Datei, falschem Typ oder ungültiger Adresse.

Jede Änderung landet im Audit-Log (`tenant_admin_audit_events`, Ziel `logo`, Aktionen `branding.logo_set` und `branding.logo_removed`, mit vorher/nachher, Rolle und Kanal `admin_ui`, `api` oder `ai`) und erscheint unter Team im Verlauf.

## Einspielen

Die Migration vor dem Merge einspielen; der Admin ohne Migration findet `get_tenant_logo_v1` nicht und zeigt den Namen. Die Migration legt den Bucket `tenant-logos` an (oder setzt dessen Einstellungen zurück) und braucht das Storage-Schema des Supabase-Projekts. Die Admin-Oberfläche hat keine Content-Security-Policy, Bilder von der Shop-Domain laden ohne weitere Anpassung. Nur zum Zeichnen in ein Menü-Banner braucht eine Logo-Adresse CORS; der Shop sendet es für `/images/logo.svg` und `/images/logo.png` (`apps/ordering/public/_headers`).
