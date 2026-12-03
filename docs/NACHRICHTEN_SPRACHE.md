# Nachrichten an Gastronomen in ihrer Sprache

Stand: 31.10.2026. Alles, was die Plattform an Inhaber und Mitarbeiter eines Betriebs schickt (E-Mails, Alarme, später Abendbericht, Push und Entscheidungen), soll in der Sprache der Person ankommen. Shop, Website und Admin bleiben Deutsch, ebenso alle Mails an Gäste und an den Plattform-Betreiber.

Code: `packages/messages` (`@koefteman/messages`). Tests: `node --test 'packages/messages/tests/*.test.mjs'`, Typen: `pnpm --filter @koefteman/messages typecheck`.

Stand dieser Stufe: Einladung, Betriebs-Alarm und Zahlungs-Alarme kommen aus dem Katalog, in der Sprache des Empfängers. Der Katalog enthält nur Deutsch, deshalb gehen alle drei weiter auf Deutsch hinaus, Byte für Byte wie vor der Umstellung (die Tests der Absender halten die alten Texte fest). `tenant_invitations.locale` setzt noch niemand; das Sprachfeld im Einladungsformular und der Rückfall auf die gespeicherte Sprache eines schon vorhandenen Kontos kommen in einer späteren Stufe.

## Absender

| Nachricht | Absender | Sprache |
|---|---|---|
| Team-Einladung | `apps/admin/src/worker.ts` (`invitationMail`) | die Sprache, die der Einladende gewählt hat (`tenant_invitations.locale`), sonst Deutsch |
| Betriebs-Alarm an die Alarm-Adresse | `apps/ordering/src/worker.ts` (`tenantAlertMail`) | `message_locale_for_v1(Betrieb, Alarm-Adresse)` |
| Zahlungs-Alarme an die Restaurant-Adresse | `supabase/functions/order-notifications/notifications.ts` (`renderRestaurantMail`) | `message_locale_for_v1(Betrieb, Restaurant-Adresse)` |

- `message_locale_for_v1` (Migration `202611011001_user_message_locale.sql`): ein Mitglied des Betriebs mit dieser Adresse, sonst der erste Inhaber, sonst Deutsch.
- Lässt sich die Sprache nicht lesen (Datenbank nicht erreichbar, Fehler; bei der Einladung auch nach mehr als 2 Sekunden), geht die Nachricht auf Deutsch hinaus, und es wird `message_locale_unavailable` geloggt, ohne Adresse oder Inhalt.
- Alle drei Mails haben einen Text- und einen HTML-Teil. Der Plattform-Alarm an den Betreiber bleibt Deutsch und reiner Text.

### Edge Function

Die Edge Function (Deno) nutzt eine Kopie des Pakets in `supabase/functions/_shared/messages/`, denn das Deploy bündelt nur, was unter `supabase/functions` liegt, und Deno braucht `.ts` an relativen Imports. Die Kopie ist bis auf diese Endungen gleich; `tests/edge-copy.test.mjs` schlägt fehl, wenn sie vom Paket abweicht. Nach jeder Änderung in `packages/messages/src` neu erzeugen: `pnpm --filter @koefteman/messages sync:edge`, danach die Function neu deployen.

## Katalog

- `src/catalog/de.ts` ist die Quelle: Schlüssel, Texte, typisierte Variablen und Pluralvariable.
- Eine Übersetzung (`tr.ts`, `ar.ts` …) enthält nur Texte und ihren Prüfstand (`status: 'machine' | 'reviewed'`, `reviewedBy`, `sourceHash`). Sie wird in `src/catalog/index.ts` eingetragen und braucht ein Format in `src/format.ts`.
- Ein Eintrag mit Betreff (`subject`) ist eine Mail; ohne Betreff ist er ein Baustein (Rollenname, Alarm-Signal, Status), den andere Einträge als Variable `message` einsetzen.
- Mehrzahl: ein Objekt nach CLDR-Kategorie (`one`, `other`; Arabisch hat `zero, one, two, few, many, other`), gewählt über `Intl.PluralRules` mit der Variable in `plural`.

## Aufruf

`renderMessage(key, locale, vars)` aus `@koefteman/messages/render` liefert `{ locale, lang, dir, fallback, subject, text, html }`.

- Variablen sind typisierte Werte, keine fertig formatierten deutschen Texte: `text`, `number`, `money` (`{ cents, currency }`), `dateTime.long` / `dateTime.medium` (`{ at, timeZone }`), `message` (ein anderer Eintrag), `lines` und `list`. TypeScript prüft Schlüssel und Variablen (`tests/types.check.ts`); zur Laufzeit wirft eine fehlende oder falsch typisierte Variable einen Fehler, statt einen kaputten Text zu verschicken.
- `html` ist der Text HTML-escaped. `mailHtml(rendered)` aus `@koefteman/messages/mail` macht daraus den HTML-Teil einer Mail: Absätze, Zeilenumbrüche als `<br>`, der schlichte Rahmen der Zahlungs-Alarme und in einer RTL-Sprache `lang`, `dir` und Rechtsbündigkeit.
- `locale` ist die Sprache der Person (`tr`, `tr-TR` …). Ohne Angabe gilt Deutsch.

## Rückfall auf Deutsch

Fehlt der Schlüssel in der Sprache oder gibt es die Sprache nicht im Katalog, geht der Eintrag auf Deutsch hinaus. Dann wird `message_fallback` mit Schlüssel, Sprache und Grund geloggt, nie mit Inhalt. Fällt ein Eintrag zurück, sind auch seine Bausteine Deutsch, damit kein Satz zwei Sprachen mischt. Fehlt nur ein Baustein in einem übersetzten RTL-Text, wird der deutsche Baustein als Ganzes isoliert.

Rechtlich verbindliche Texte (Entscheidungen, Einwilligungen) bekommen mit der Stufe „Entscheidungen“ eine eigene Prüfpflicht für Übersetzungen.

## Formate

- Sprache: die der Person. Währung: immer die des Betriebs, nie umgerechnet, ohne Vorgabe (`currency` muss gesetzt sein). Zeitzone: immer die des Betriebs (`timeZone` muss gesetzt sein).
- Ziffernsystem und Kalender sind je Sprache festgelegt, statt den ICU-Vorgaben von Workers, Deno und Node zu vertrauen: westliche Ziffern und gregorianischer Kalender, auch für Arabisch und Persisch (wie auf Bon und Kontoauszug).
- Zahlen (Anzahl, Minuten) ohne Tausendertrennzeichen, wie die Mails sie heute schreiben.
- `tests/format.test.mjs` hält die erwarteten Texte je Sprache fest, damit eine geänderte ICU-Version auffällt.

## Arabisch und Persisch

- In einer RTL-Sprache wird jede Variable isoliert: im Text, Betreff und Push mit FSI … PDI (U+2068 … U+2069), im HTML mit `<bdi>`. Deutsche und andere LTR-Ausgaben bleiben unverändert.
- `wrapHtml` setzt `lang`, `dir="rtl"` und Rechtsbündigkeit um den Mail-Inhalt; `pushOptions` liefert `lang` und `dir` für `showNotification`.
- Ein RTL-Text beginnt mit einem RTL-Buchstaben (nicht mit einer Variable) und enthält keine festen Richtungszeichen (LRM, RLM …).

## Neue Texte

`tests/catalog-sync.test.mjs` prüft jede Katalogsprache gegen Deutsch:

1. jeder deutsche Schlüssel in jeder Sprache, keine zusätzlichen;
2. dieselben Platzhalter;
3. genau die Pluralformen der Sprache;
4. die RTL-Regeln oben.

Übersetzungen, die aus einem älteren deutschen Text gemacht wurden (`sourceHash` passt nicht mehr), erscheinen als Warnung.

Ein neuer deutscher Schlüssel ohne Übersetzungen lässt diesen Test scheitern, sobald es eine Übersetzung gibt.
