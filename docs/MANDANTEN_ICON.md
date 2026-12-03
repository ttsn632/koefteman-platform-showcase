# Icon des Betriebs (Browser-Tab, Home-Bildschirm, App-Manifest)

Shop und Admin zeigen das Icon des Betriebs im Browser-Tab (Favicon) und als Symbol auf dem Home-Bildschirm von iPhone, iPad und Android (apple-touch-icon, im Shop zusätzlich das Web-App-Manifest). Der Admin hat kein Manifest: so öffnet er sich vom Home-Bildschirm weiter als eigene App ohne Safari-Leiste (Küchen-iPad, docs/KITCHEN_DELIVERY_UX.md). Ohne Icon zeigen beide ein neutrales Plattform-Icon (dunkles Quadrat mit vier Kacheln, ohne Mandanten-Branding). Das Logo oben links im Admin ist davon getrennt (docs/MANDANTEN_LOGO.md).

Migration: `supabase/migrations/202610221001_tenant_icon.sql`. Code: `packages/branding/src/icons.ts` (Routen der Worker), `apps/admin/src/IconSettings.tsx`, `tenantIcon.ts`, `iconImage.ts`, `useTenantIcon.ts`. Tests: `supabase/tests/tenant_icon/run.sh` (SQL sowie HTTP gegen die echte Storage-API und PostgREST), `node --test packages/branding/tests/icons.test.mjs apps/admin/tests/tenant-icon.test.mjs apps/ordering/tests/tenant-icon.test.mjs`.

## Einrichtung (Admin)

Einstellungen → **Icon** (nur Inhaber und Admins eines aktiven Betriebs):

- **Icon hochladen:** ein quadratisches Bild als PNG, WebP, JPG oder SVG (Breite und Höhe dürfen um höchstens 2 % abweichen), als Rasterbild mindestens 180 × 180 px, am besten 512 × 512 px. Der Browser zeichnet daraus vier PNG-Dateien: 32 px (Tab), 180 px (apple-touch-icon, auf weißem Grund, weil iOS transparente Flächen schwarz füllt), 192 und 512 px (Manifest). Ein SVG wird dabei als Bild gezeichnet, Skripte darin laufen nie, gespeichert werden nur PNGs.
- **Icon entfernen:** Shop und Admin zeigen wieder das Plattform-Icon.
- Die Vorschau zeigt das Icon als Browser-Tab und als Symbol auf dem Home-Bildschirm, so wie der Worker es ausliefert.

Ersetzte und liegen gebliebene Dateien löscht der Admin nach jeder Änderung aus dem Ordner des Betriebs.

## Auslieferung

Beide Worker beantworten diese Pfade selbst (`run_worker_first` in `wrangler.jsonc`), `index.html` beider Apps verlinkt sie; `/manifest.webmanifest` gibt es nur im Shop:

| Pfad | Inhalt |
|---|---|
| `/icons/icon-32.png`, `/favicon.ico` | Tab-Icon (PNG, auch unter `/favicon.ico` für Clients, die die Seite nicht lesen) |
| `/icons/icon-180.png` | apple-touch-icon |
| `/icons/icon-192.png`, `/icons/icon-512.png` | Manifest-Icons |
| `/manifest.webmanifest` | nur Shop: Name des Betriebs, Icons 192 und 512 mit Version, `display: browser` |

Welcher Betrieb:

- **Shop:** der aktive Betrieb, dessen `tenants.domain` der Host der Anfrage ist (z. B. `koefteman.de`). Unbekannte Domain oder gesperrter Betrieb: Plattform-Icon.
- **Admin:** der Betrieb aus `?tenant=<uuid>`. Der Admin kennt ihn erst nach der Anmeldung und setzt dann die Links im `<head>` auf `?tenant=<id>&v=<version>`. Vor der Anmeldung und nach der Abmeldung zeigt er das Plattform-Icon. Gesperrte Betriebe behalten ihr Icon im Admin.
- Fehlt eine Größe (z. B. ein API-Client hat nur die 512-Datei hochgeladen), liefert der Worker die 512-Datei. Fehlt auch sie oder ist sie kein PNG, liefert er das Plattform-Icon.

Die Dateien bleiben im privaten Bucket; der Worker liest sie mit dem Service-Role-Schlüssel und hält sie im Edge-Cache (nach Dateiname, der sich nie ändert). Ein gesetztes Icon ist damit öffentlich: wer den Shop öffnen kann oder die ID des Betriebs kennt, kann es laden.

**Caching:** Die Version ist die UUID des Icon-Satzes (bzw. die Version des Plattform-Icons). Eine Adresse mit der aktuellen `?v=` ist ein Jahr gültig (`immutable`); ein neues Icon bekommt neue Adressen, Shop-Manifest und Admin zeigen es sofort. Die Adressen ohne Version aus `index.html` sind fünf Minuten gültig und werden danach per ETag geprüft (304, wenn unverändert); ein neues Icon erreicht offene Shop-Tabs also nach wenigen Minuten. Browser halten Favicons zusätzlich in einem eigenen Cache, ein Neuladen der Seite hilft.

Das Plattform-Icon steht als Base64 in `packages/branding/src/platformIcons.ts`, erzeugt von `packages/branding/scripts/platform-icons.py` (Pillow).

## Zugriff

| Wer | Darf |
|---|---|
| jedes Mitglied des Betriebs, auch wenn der Betrieb gesperrt ist | Icon lesen (`get_tenant_icon_v1`) und die Dateien laden |
| Inhaber und Admins eines aktiven Betriebs | Dateien in den eigenen Ordner hochladen (höchstens 20 Dateien), Icon setzen, ersetzen, entfernen, nicht mehr verwendete Dateien löschen |
| Shop- und Admin-Worker (Service-Role) | Icon lesen und öffentlich ausliefern |
| alle anderen | nichts direkt in Datenbank oder Storage |

Durchgesetzt in Postgres: Storage-Policies auf `storage.objects` (`tenant_icons_member_select`, `tenant_icons_manager_insert`, `tenant_icons_manager_delete`), der Bucket selbst (privat, nur PNG, 1 MB je Datei) und die RPCs. Dateien werden nie überschrieben (keine Update-Policy); die Dateien des aktuellen Icons können nicht gelöscht werden. `tenants.icon_path` ist für Mitglieder nicht direkt schreibbar.

## Schnittstellen (Admin, API und KI nutzen dieselben)

| Vorgang | Schnittstelle | Wer |
|---|---|---|
| Icon lesen | `rpc/get_tenant_icon_v1(p_tenant_id)` → `{path, sizes, bytes, updatedAt, canEdit}` | jedes Mitglied |
| Dateien hochladen | Storage `POST /storage/v1/object/tenant-icons/<tenant_id>/<uuid>-<32/180/192/512>.png` mit dem Token des Mitglieds, `content-type: image/png`, ohne Überschreiben; Pflicht ist nur die 512-Datei (512 × 512 px) | Inhaber/Admin |
| Satz als Icon setzen | `rpc/set_tenant_icon_v1(p_tenant_id, p_path, p_source)` mit `p_path = <tenant_id>/<uuid>` | Inhaber/Admin |
| Icon entfernen | `rpc/set_tenant_icon_v1(p_tenant_id, null, p_source)` | Inhaber/Admin |
| Nicht mehr verwendete Dateien löschen | Storage `DELETE /storage/v1/object/tenant-icons` mit `{prefixes: [...]}` | Inhaber/Admin |

`set_tenant_icon_v1` gibt zusätzlich `replacedPath` zurück: den Satz, der nicht mehr das Icon ist und jetzt gelöscht werden darf. Fehler: `42501` ohne Berechtigung, `22023` bei ungültigem Pfad, fehlender oder zu großer 512-Datei, falschem Typ oder unbekanntem Kanal.

Jede Änderung landet im Audit-Log (`tenant_admin_audit_events`, Ziel `icon`, Aktionen `branding.icon_set` und `branding.icon_removed`, mit vorher/nachher, Rolle und Kanal `admin_ui`, `api` oder `ai`) und erscheint unter Team im Verlauf.

## Einspielen

Die Migration vor dem Deploy der Worker einspielen. Ohne Migration findet der Worker `tenants.icon_path` nicht und liefert das Plattform-Icon (kurz gecacht), der Admin findet `get_tenant_icon_v1` nicht und lässt die Links auf dem Plattform-Icon. Die Migration legt den Bucket `tenant-icons` an (oder setzt dessen Einstellungen zurück). Für Köfteman: nach dem Deploy unter Einstellungen → Icon das quadratische Köfteman-Icon hochladen.

Hinweis Google-Anmeldung: Name und Logo, die Google beim Anmelden zeigt, kommen aus dem Branding des OAuth-Zustimmungsbildschirms in der Google Cloud Console (docs/SOCIAL_LOGIN.md), nicht aus dem Favicon. Das Favicon erscheint im Browser-Tab und in Googles Suchergebnissen.
