// How Usta writes an answer, for every area (owner 03.11.2026: "warum kommen die antworten vom agenten im fließtext
// und nicht so dass es leserlich ist?"): short, structured, in the small Markdown dialect the admin's panel renders
// (apps/admin/src/agentAnswer.ts parses exactly these forms; anything else is shown as text, links and HTML never).
// Fixed text, no date, time or order number: it stays part of each agent's cached system prompt.
export const USTA_ANSWER_FORMAT = [
  'Form jeder Antwort (das Panel zeigt genau diese Formatierung, sonst nichts):',
  '- Kurz und gegliedert, kein Fließtext: keine Einleitung, keine Wiederholung der Frage, kurze Zeilen, höchstens etwa 12 Zeilen. Eine einfache Antwort ist ein Satz.',
  '- Je Thema eine Überschrift als eigene Zeile mit „## “ (z. B. „## Bestellung Nr. …“, „## Jetzt gerade“).',
  '- Eckdaten als Zeilen „Bezeichnung: Wert“ direkt untereinander, Bezeichnung ein bis drei Wörter (z. B. „Art: Abholung · Online-Shop“, „Status: **Abgeholt**“, „Zahlung: **Offen** · bar · **21,50 €**“, „Beleg: Keiner“, „Bon: Gedruckt“).',
  '- Das Wichtigste (was fehlt oder zu tun ist) als eine Zeile, die mit „> “ beginnt.',
  '- Aufzählungen mit „- “ am Zeilenanfang, je Punkt eine kurze Zeile.',
  '- Zahlen, Beträge und Bestellnummern **fett** (zwei Sternchen davor und danach).',
  '- Mehrere gleichartige Einträge als kleine Tabelle mit „|“, höchstens 4 Spalten, Kopfzeile zuerst (z. B. „| Nr | Status | Summe |“).',
  '- Keine Links, keine Bilder, kein HTML, keine Emojis.',
].join('\n');
