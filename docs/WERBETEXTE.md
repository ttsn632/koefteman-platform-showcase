# Werbetexte (Texte des Werbemittel-Pakets)

Zu jedem Menü-Banner erzeugt der Admin die Texte für Google Ads, Meta (Instagram/Facebook), TikTok und einen Instagram-/Facebook-Post. Sie entstehen aus festen deutschen Vorlagen, nicht aus KI: Die Software setzt nur Fakten ein, die auch das Banner zeigt. Gleiches Menü, gleiche Texte. Ein späteres Umformulieren durch Usta muss dieselbe Limit-Prüfung bestehen.

Code: `apps/admin/src/adCopy.ts` (Vorlagen, Limit-Prüfung, Hashtags), `apps/admin/src/AdHashtagSettings.tsx` (Einstellungen → Werbetexte). Migration: `supabase/migrations/202611032801_tenant_ad_hashtags.sql`. Tests: `node --test apps/admin/tests/ad-copy.test.mjs` (aus `apps/admin`), `supabase/tests/ad_hashtags/run.sh` (SQL, braucht Docker).

## Was eingesetzt wird

- **Titel** des Banners (`composition.title`).
- **Inhalt** des Menüs: die Zeilen von `menuBannerLines` („Köfte im Brot, Pommes und Getränk nach Wahl“).
- **Preis** des Shops (`get_menu_offers_v1`), geschrieben wie im Banner („11,90 €“, „24 €“).
- **„statt“-Preis** nur, wenn das Banner ihn zeigt (`savingShown`: Schalter an und die Summe der Einzelpreise liegt über dem Menüpreis). Er steht immer direkt hinter dem Preis („11,90 € statt 14,20 €“). Sonst kommt „statt“ in keinem Text vor.
- **Name** und **Domain** des Betriebs, die **Hashtags** des Betriebs (unten).

Die Vorlagen nennen keinen Artikel vor dem Menünamen („Das …“/„Die …“), damit jeder Name grammatisch passt. Sie versprechen nichts, was nicht im Banner steht (keine Lieferung, kein „frisch“, kein „bestes“).

## Limits

Gezählt wird in Unicode-Zeichen nach NFC-Normalisierung, ein „ö“ zählt also einmal, auch wenn es als „o“ plus Trema getippt wurde. Alle Texte werden in NFC ausgegeben.

| Text | Limit | Anzahl |
|---|---|---|
| Google Anzeigentitel | 30 | 3–5, keine doppelten, kein „!“ |
| Google langer Anzeigentitel | 90 | 1 |
| Google Beschreibung | 90 | 2–3 |
| Google Unternehmensname | 25 | 1 |
| Meta Primärtext | 125 (damit nichts hinter „Mehr“ verschwindet) | 1 |
| Meta Überschrift, Beschreibung | 27 | je 1 |
| TikTok-Text inkl. Hashtags | 100 | 1 |
| Instagram-/Facebook-Post | 2200, höchstens 30 Hashtags | 1 |

## Wenn ein Text zu lang ist

Jeder Text hat eine Kette kürzerer Varianten, die letzte passt immer:

- **Inhalt:** Fehlt Platz, nennt der Text weniger Zeilen und endet mit „und mehr“ („Köfte im Brot, Pommes und mehr“). So behauptet er nie weniger, als das Menü enthält, und schneidet kein Wort an.
- **Langer Menüname:** Passt der Name nicht, nimmt der Text eine Fassung ohne Namen („Menü für 11,90 €“, „Jetzt online bestellen“). Ein Name wird nie gekürzt.
- **TikTok:** Der erste Text, der mit mindestens dem ersten Hashtag passt; weitere Hashtags fallen von hinten weg.
- **Google Unternehmensname:** über 25 Zeichen wird nach dem letzten ganzen Wort gekürzt; ist schon das erste Wort zu lang, bleibt das Feld leer und der Inhaber trägt es selbst ein.

`checkAdCopy` prüft ein fertiges Paket (auch von Hand geänderte Texte) und nennt jeden Text über dem Limit, fehlende Texte, zu wenige oder doppelte Google-Titel, „!“ im Google-Titel und mehr als 30 Hashtags im Post.

## Hashtags des Betriebs

Einstellungen → **Werbetexte** (nur Inhaber und Admins eines aktiven Betriebs). Die Hashtags stehen unter dem TikTok-Text (so viele, wie passen, von vorne) und unter dem Post (alle).

- Gespeichert in `tenants.ad_hashtags`: `null` = Standard, `{}` = keine Hashtags, sonst die Liste in ihrer Reihenfolge.
- **Standard:** der Name des Betriebs als ein Hashtag, klein und ohne Leer- und Sonderzeichen („Restaurant Roma“ → `#restaurantroma`). „Standard verwenden“ setzt die Liste zurück.
- **Köfteman** startet mit der Liste des Inhabers (04.11.2026): `#köfteman #köfte #menü #badnauheim`.
- Ein Hashtag ist „#“ plus 1–49 Buchstaben (auch Umlaute), Ziffern oder „_“; höchstens 30; keiner doppelt (Groß-/Kleinschreibung egal). Im Feld trennen Leerzeichen, Kommas oder Zeilenumbrüche, das „#“ ist optional. Die Datenbank prüft dieselben Regeln (`tenants_ad_hashtags_check`) und lässt nur Inhaber und Admins schreiben (`tenants_update_manager`).
