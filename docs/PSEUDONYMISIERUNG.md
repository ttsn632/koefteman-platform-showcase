# Pseudonymisierung vor dem Modellaufruf

Stand: 2026-10-31

Das Paket `@koefteman/privacy` (`packages/privacy`) ersetzt Personen und Kennungen durch Platzhalter, bevor Text oder strukturierter Kontext an ein Sprachmodell geht, prüft die Antwort und setzt danach die echten Werte wieder ein. Es ist die gemeinsame Grundlage für die Wissenssuche (RAG, Admin-Chat mit Quellen) und die Agenten (erster: Küchen-Agent, `docs/KUECHEN_AGENT.md`). Das Paket ruft selbst kein Modell auf und speichert nichts dauerhaft.

Pseudonymisierung ist **keine Anonymisierung**: Freitext und Kombinationen von Merkmalen können Personen weiter erkennbar machen. Sie ersetzt deshalb weder die Datenminimierung (nur die Felder, die zur Frage nötig sind, über Views mit erlaubten Spalten) noch Auftragsverarbeitungsvertrag, EU-Region und „kein Training“ beim Anbieter. Fachprüfung nötig.

## Ablauf pro Anfrage

1. **Kontext sammeln**: Das Backend holt nur die nötigen Felder und die beteiligten Personen per ID aus der Datenbank (mit RLS und Rollenprüfung).
2. **Sensible Kategorien sperren**: `assertModelAllowed(context)` wirft, wenn ein Teil als sensibel markiert ist (siehe unten). Alternativ `withoutSpecialCategories(context)` (Verhalten dort).
3. **Ersetzen**: `createPseudonymSession({ entities })` und `session.pseudonymize(text)` bzw. `session.pseudonymizeContext(objekt)`.
4. **Modellaufruf** mit dem pseudonymisierten Text; Logs nur über `createSafeLogger(session)`.
5. **Antwort prüfen und wiedereinsetzen**: `session.restore(antwort)`. Bei einem Befund liefert es `ok: false` und keinen Text; der Aufrufer fragt neu an oder meldet einen Fehler. Befunde allein liefert `session.check(antwort)`. Im Vorführ-Modus (`docs/VORFUEHRMODUS.md`) setzt `session.restore(antwort, { mask: true })` statt der echten Werte deren unkenntliche Form ein („M***“, „+49 *** ** 12“, „***@***“, `src/mask.ts`); die Prüfung bleibt dieselbe.

```ts
import { assertModelAllowed, createPseudonymSession, createSafeLogger } from '@koefteman/privacy';

assertModelAllowed(context);                                   // wirft bei Art.-9-Markierung
const session = createPseudonymSession({ entities: [
  { type: 'customer', id: customer.id, name: customer.name, phone: customer.phone, email: customer.email },
  { type: 'driver', id: driver.id, name: driver.name },
] });
const prompt = session.pseudonymize(question);                 // "Wann hat KUNDE_Q zuletzt bestellt?"
const log = createSafeLogger(session);
log.info('model.request', { prompt });
const result = session.restore(modelAnswer);                   // { ok, text, issues }
```

## Platzhalter

- Form `PRÄFIX_CODE`: `KUNDE_`, `FAHRER_`, `MITARBEITER_`, `PERSON_` mit Buchstaben (`KUNDE_Q`, `PERSON_AB`); `EMAIL_`, `TELEFON_`, `IBAN_`, `ADRESSE_`, `KUNDENNR_`, `KENNUNG_`, `REF_` mit Zahlen (`IBAN_17`).
- Der Code wird **pro Sitzung zufällig** aus den freien Codes gezogen (CSPRNG). Er hängt weder von der Datenbank-ID noch von der Reihenfolge der Personen ab; dieselbe Person bekommt in einem anderen Chat einen anderen Platzhalter.
- Innerhalb einer Sitzung behält eine Person oder ein Wert seinen Platzhalter, auch in anderer Schreibweise (Telefon `0176 …`, `+49 176 …`, `0049 (0)176/…`; E-Mail in Groß- und Kleinschreibung; IBAN mit und ohne Leerzeichen).
- Ein Genitiv-s bleibt außerhalb des Platzhalters (`KUNDE_Qs Bestellung` wird `Max Müllers Bestellung`).
- Steht im Eingangstext schon etwas, das wie ein Platzhalter aussieht (eine Kundennotiz „KUNDE_A“), wird es nie mit einem eigenen verwechselt: ein bereits vergebener wird zu einem Verweis auf den wörtlichen Text, ein fremder wird in dieser Sitzung nie vergeben.

## Was ersetzt wird

Reihenfolge:

1. **Kontaktdaten bekannter Personen** in der Schreibweise aus der Datenbank.
2. **Muster** (`src/detectors.ts`): E-Mail (auch „max (at) example (punkt) de“), IBAN (Prüfziffer; deutsche IBAN mit Tippfehler zählt trotzdem), Datenbank-IDs (UUID), Kundennummern und andere Kennungen nach einer Bezeichnung („Kundennummer“, „Kd.-Nr.“, „Müşteri No“, „Steuer-ID“, „Personalnummer“, „SV-Nummer“ …), Telefonnummern deutsch und international (Daten, Uhrzeiten, Beträge und Postleitzahlen nicht), Straße mit Hausnummer samt PLZ und Ort sowie PLZ mit Ort („20000 Bestellungen“ oder „12500 Euro“ nicht).
3. **Namen bekannter Personen** (Kunde, Fahrer, Mitarbeiter per ID aus der Datenbank): ganzer Name, Aliasse und Vor- bzw. Nachname allein (ab 3 Zeichen, abschaltbar mit `nameParts: false`), in jeder üblichen Schreibweise: mit und ohne Umlaute und türkische Buchstaben (`Müller`, `Mueller`, `Muller`; `Şahin`, `Sahin`; `Yılmaz`, `Yilmaz`, `YILMAZ`; `İbrahim`, `Ibrahim`), jede Groß- und Kleinschreibung, Genitiv, türkische Endung nach Apostroph (`Ayşe’nin`). Ein Name innerhalb eines anderen Worts bleibt („Tolgahan“).
4. **Namensschicht** (optional, Standard an): Anrede („Herr Schmidt“, „Frau Dr. Özlem Çelik“, „Familie Kaya“, „Sayın Yılmaz“, „Kemal Bey“, „Ayten Hanım“) und häufige deutsche und türkische Vornamen mit folgendem Nachnamen. Sie ist nur eine zusätzliche Schicht, nie der einzige Schutz; `nameDetectors: false` schaltet sie ab, eigene Listen gehen über `firstNameDetector(namen)`.

**Mehrdeutige Namen**: Teilen sich zwei bekannte Personen einen Namen oder Namensteil („Tolga“ bei Tolga Yılmaz und Tolga Kaya), wird er trotzdem ersetzt, aber durch einen eigenen `PERSON_`-Platzhalter, nie durch den einer der beiden. Welche Person gemeint ist, entscheidet die Auswahl per ID (Personensuche, später), nicht das Raten. Ausnahme: Eine Person mit `yields: true` (z. B. ehemalige Mitarbeiter in Usta Arbeitszeiten) weicht; teilt sie den Namensteil mit genau einer Person ohne `yields`, bekommt diese ihn. Versteckt bleibt er in jedem Fall.

**Strukturierter Kontext**: Schlüssel bleiben; Wahrheitswerte und fachliche Zahlen (Beträge, Mengen) auch. Persönliche Felder (`email`, `phone`, `iban`, `address`, `customerName`, `firstName`, `vorname`, `customerNumber` …; `name` nur innerhalb einer Person wie `customer.name`, nicht bei `items[].name`) werden als Ganzes zu einem Platzhalter – auch als Zahl oder BigInt und auch wenn kein Muster greift. Schlüssel wie `customerId` oder `userId` werden zu `REF_`; bloßes `id` nur innerhalb einer Person (`customer.id`), außerhalb (Produkt-, Bestell-ID) bleibt klar. Rein numerische Referenzwerte werden weder im Freitext ersetzt noch in der Antwort als Klartext gescannt (eine nackte Zahl ist von Betrag/Menge nicht unterscheidbar); formatierte Referenzen mit Buchstaben oder Trennzeichen (z. B. `KD-4712`, UUID) bleiben im Clear-Scan, und erkennbare Kundennummern greift die Musterschicht. `fieldKinds` ergänzt oder entfernt Felder.

## Antwortprüfung

`session.check(antwort)` bzw. `session.restore(antwort)` meldet:

- `unknown_placeholder`: ein Platzhalter, den diese Sitzung nicht vergeben hat (`KUNDE_Z`, `KUNDE_4711`). Er wird nie aufgelöst.
- `clear_value`: ein echter Name einer bekannten Person, Klarwerte ausgegebener Personen-Platzhalter (inkl. Namensteile) oder Kontaktdaten bzw. formatierte Referenzen im Klartext (Telefon, E-Mail, IBAN, Adresse, Kennung, REF_ mit Buchstaben/Trennern; rein numerische REF_-Werte nicht). Das Modell darf sie nicht kennen.
- `invented_name`: ein von der Namensschicht erkannter Name, den es nicht von uns hat.

Ein Befund nennt Art, Stelle und Erkennungsregel, **nie den Wert**, und darf so ins Log.

## Mapping und Logs

- Das Mapping (Platzhalter zu echtem Wert) liegt nur im Sitzungsobjekt im Speicher. `JSON.stringify(session)` und `util.inspect` zeigen nur die Anzahl der Platzhalter.
- `createMemoryMappingStore()` hält Sitzungen für Folgefragen kurz im Speicher: Standard 15 Minuten, höchstens 1 Stunde, Lesen verlängert nicht, begrenzte Anzahl. Es gibt **keine Tabelle** und keine Migration.
- Der Chatverlauf wird mit strukturierten Verweisen (Kunden-ID) gespeichert und bei jedem neuen Modellaufruf mit einer neuen Sitzung erneut pseudonymisiert. Was der Nutzer sieht, darf Klartext sein. Bereits pseudonymisierten Text nicht noch einmal durch eine Sitzung schicken.
- `createSafeLogger(session)` schreibt jedes Feld nur in pseudonymisierter Form (auch Fehlertexte und den Ereignisnamen; Fehler nur mit Name und Nachricht, ohne Stack).

## Besondere Kategorien (Art. 9 und 10 DSGVO)

Gesundheit, Religion, Gewerkschaft, ethnische Herkunft, politische Meinung, Sexualleben, genetische und biometrische Daten sowie Strafsachen gehen nicht an ein Cloud-Modell, auch nicht pseudonymisiert. Der Wächter (`src/guard.ts`) liest nur Markierungen: `sensitive: true` (das Feld der sensiblen Briefe, siehe `docs/BELEGE.md`) oder `specialCategories` / `special_categories` an einem beliebigen Objekt im Kontext. Er sperrt im Zweifel: unbekannte Kategorien und unbekannte Ziele zählen als sensibel bzw. Cloud. Ein lokales, selbst betriebenes Modell (`'local'`) darf markierte Daten sehen. `withoutSpecialCategories` entfernt jedes Objekt, das selbst oder über einen Nachfahren markiert ist, vollständig aus Arrays und Objekten (Geschwisterinhalt neben nested Tags geht mit); eine Markierung am Root verwirft den ganzen Kontext. Die automatische Markierung eingehender Briefe bleibt die Regel in `packages/documents/src/sensitive.ts`.

## Grenzen und später

- Freitext bleibt Fremdinhalt und kann Prompt Injection enthalten; das Paket ändert daran nichts.
- Straßennamen ohne Hausnummer, Spitznamen und Namen ohne Anrede, die nicht in der Liste stehen, erkennt nur die Zuordnung bekannter Personen.
- Personensuche und @-Erwähnung im Chat, Löschung von Embeddings und die Experten-Anbindung kommen später.

## Tests

```sh
node --test packages/privacy/tests/*.test.mjs
```

Nur erfundene Testdaten. Abnahmekriterium im Test: Im Request an das Modell steht kein Klarname, keine Telefonnummer, keine E-Mail-Adresse und keine IBAN, auch mit mehreren Personen in einer Frage.
