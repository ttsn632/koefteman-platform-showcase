# Usta in Öffnungszeiten und Statistiken (Stufe 2)

Wunsch des Inhabers vom 02.12.2026: „was kann denn usta alles? ich will vom chat aus ab jetzt alles machen. z.b. belege scannen etc. auch eigentlich alles“. Das ist der Ausbau von Usta in Stufen; Stufe 1 waren die Belege im Chat (`docs/USTA_BELEGE.md`). Diese Stufe bringt **Öffnungszeiten** (lesen und Änderungen vorschlagen) und **Statistiken** (nur lesen) in den Chat, im Admin und in der App „Usta“.

Die Leitplanken bleiben: Usta schlägt vor, der Mensch bestätigt auf der Karte; nur der Inhaber löscht; Zahlungsanbieter und Rechtstexte nur im Geführten Ablauf; Kundendaten nur pseudonymisiert; Zugangsdaten nie an das Modell. Beide Bereiche sind **für jeden Betrieb aus**, auch für Köfteman, bis der Inhaber sie freigibt.

Migration: `supabase/migrations/202612022301_usta_hours_stats.sql`. Code: `packages/agents/src/hours.ts` und `packages/agents/src/stats.ts` (mit `packages/agents/src/ustaDates.ts`), Worker `apps/admin/src/worker.ts` (`/api/agent/hours/*`, `/api/agent/stats/*`), `apps/admin/src/hoursAgentModel.ts` (Karte, Routing), `apps/admin/src/statsAgentModel.ts` (Routing), `apps/admin/src/useKitchenAgent.ts` (Fragen, Karte, Bestätigen), `apps/admin/src/ui/AgentMessages.tsx` (`HoursCardView`), `apps/admin/src/AdminShell.tsx` und `apps/admin/src/UstaRoot.tsx` (Panel), `apps/admin/src/SettingsPage.tsx` und `apps/admin/src/ClosedDaysSettings.tsx` (Einstellungen → Öffnungszeiten). Tests: `supabase/tests/usta_hours_stats/run.sh`, `node --test packages/agents/tests/hours.test.mjs packages/agents/tests/stats.test.mjs apps/admin/tests/usta-hours-stats-worker.test.mjs apps/admin/tests/usta-hours-stats-chat.test.mjs apps/admin/tests/usta-hours-settings.test.mjs apps/admin/tests/usta-stats-parity.test.mjs`.

## Bereiche und Schalter

Beide Bereiche gibt es seit Schritt 0 (`docs/USTA_BEREICHE.md`), die Matrix bleibt:

| Bereich | Inhaber | Admin | Küche | Service (`staff`) | Kasse | Fahrer |
|---|---|---|---|---|---|---|
| Öffnungszeiten (`hours`) | vorschlagen | vorschlagen | – | lesen | lesen | – |
| Statistiken (`stats`) | lesen | lesen | – | – | – | – |

Die Migration schaltet nichts ein. Einschalten nur der Betreiber per SQL, auf Wort des Inhabers, auditiert:

```sql
select public.set_usta_area_v1('<tenant-id>', 'hours', true, null, '<wer>, <Datum>');  -- Öffnungszeiten an
select public.set_usta_area_v1('<tenant-id>', 'stats', true, null, '<wer>, <Datum>');  -- Statistiken an
select public.set_usta_area_v1('<tenant-id>', 'hours', false, null, '<wer>, <Datum>'); -- aus
```

Über allem bleibt der Usta-Schalter des Betriebs (`set_kitchen_agent_v1`). Gates für Worker und Admin unter dem JWT der Person: `usta_hours_access_v1(tenant)` und `usta_stats_access_v1(tenant)` (`{enabled, role, released, access}`).

## Geschlossene Tage (neu, auch ohne Usta)

Bisher gab es nur feste Zeiten je Wochentag und die Pause der Bestellannahme. Neu ist `tenant_closed_days` (Betrieb, Tag, kurzer Anlass bis 120 Zeichen): ein Feiertag oder Betriebsferien.

- **Bestellschutz**: `tenant_hours_open_at` (und damit `tenant_is_open`, das Anlegen einer Bestellung und der Status des Shops) behandelt einen geschlossenen Tag als zu. Ein Fenster über Mitternacht gehört zu dem Tag, an dem es beginnt: Ist Freitag geschlossen, ist Freitag 18:00 bis Samstag 02:00 zu; ist Samstag geschlossen, bleibt Samstag 00:00–02:00 aus dem Freitagsfenster offen. `tenant_next_order_acceptance_at` (nächste Öffnung) überspringt geschlossene Tage und sucht bis zu 60 Tage voraus (vorher 8).
- **Einstellungen → Öffnungszeiten → Geschlossene Tage**: Liste ab heute, Tag hinzufügen (`add_closed_day_v1`, heute bis ein Jahr voraus) und entfernen (`remove_closed_day_v1`). Inhaber und Admin, auditiert in `tenant_admin_audit_events` (`opening_hours.closed_day_added` / `_removed`). Lesen dürfen alle Mitglieder (RLS); schreiben nur über die Funktionen.
- **Feste Zeiten** speichert der Admin jetzt über `set_opening_hours_v1` statt direkt in die Tabelle: dieselbe Prüfung (HH:MM, Öffnen ≠ Schließen, jeder Wochentag einmal), auditiert als `opening_hours.updated` mit Vorher und Nachher (nur wenn sich etwas ändert). Der Verlauf zeigt die Zeiten als „Mo 11:00–22:00“. Das Formular schickt die Woche, die es gelesen hat, als `p_expected` mit: Hat jemand die Zeiten inzwischen geändert (Usta-Karte, anderer Tab), speichert es nichts, liest den aktuellen Stand und sagt es.

## Öffnungszeiten im Chat

`POST /api/agent/hours/chat {tenantId, question, history?, stream?}`: jede Rolle, die die Matrix freigibt, Bereich offen, Modell der Plattform an. Auf der Seite **Einstellungen** antwortet Usta in Öffnungszeiten; auf anderen Seiten (und in der App „Usta“) geht eine Frage dorthin, wenn sie danach klingt (Öffnungszeit, geöffnet, aufmachen, zumachen, Ruhetag, Feiertag, Heiligabend, Silvester, Betriebsferien, Bestellannahme, pausieren, „haben/sind/machen wir … offen/auf/zu“; `isHoursQuestion`). Ausnahmen: In Sortiment und auf der Seite **Belege** bleibt die Frage bei Usta dieser Seite (auf anderen Seiten gilt das Routing auch dann, wenn dort Usta in Belege antwortet, weil Usta für die Bestellungen aus ist). Nennt die Frage eine Bestellung (`#1234`, `Nr. 1234`, „Bestellung“, „Bestellungen“), bleibt sie bei Usta für die Bestellungen: „Haben wir noch Bestellungen offen?“ bleibt dort.

Werkzeuge (je Frage höchstens vier Modellaufrufe, Budget vor jedem):

- lesen: `opening_hours` (die Woche), `closed_days` (geschlossene Tage ab heute, mit Anlass), `open_status {day, time}` (jetzt, wenn leer; sonst der Zustand zu diesem Zeitpunkt mit Grund und nächster Öffnung). Dahinter `usta_hours_read_v1` und `usta_hours_status_v1` unter dem JWT der Person (Bereich `hours`, `read`).
- vorschlagen, nur mit `propose` (Inhaber, Admin; Service und Kasse bekommen diese Werkzeuge gar nicht): `propose_opening_hours {days}` (nur die Wochentage, die sich ändern), `propose_closing_day {day, note}`, `propose_pause {mode: paused|closed_today|open, untilDay, untilTime}` (Pause höchstens 7 Tage). `hours.ts` prüft jeden Vorschlag gegen den gelesenen Stand (keine Änderung, Tag schon zu, keine Pause zum Beenden → abgelehnt) und gibt ihn mit dem **Vorher** an den Worker; höchstens drei Karten je Frage.

**Die Karte** zeigt Titel, je Zeile Vorher → Nachher und „Erst ‚Bestätigen‘ ändert etwas“. Der Worker schreibt nie.

- **Bestätigen** ruft im Admin genau eine Funktion unter dem Login der Person mit Quelle `ai` auf: `set_opening_hours_v1` mit dem gezeigten Vorher als `p_expected` (hat jemand die Zeiten inzwischen geändert, schreibt sie nichts: Hinweis `stale`, die Karte wird „Veraltet“), `add_closed_day_v1` oder `set_order_acceptance_v1`. Vor einer Pause liest die Karte den Status des Shops (`get_order_acceptance_status_v1`); wurde inzwischen pausiert oder die Pause beendet, wird sie „Veraltet“ statt zu überschreiben.
- Nach dem Bestätigen lesen Einstellungen → Öffnungszeiten (feste Zeiten, geschlossene Tage) und der Chip „Bestellannahme“ im Kopf sofort neu (`HOURS_CHANGED`).
- **Verwerfen** ändert nichts.
- Die Datenbank prüft bei Quelle `ai` erneut Usta, den Bereich und `propose` (`usta_area_role`); Service und Kasse werden mit `read_only` abgelehnt, auch bei der Pause, die Service von Hand weiter setzen darf.
- Einen geschlossenen Tag **entfernen** kann Usta nicht vorschlagen (`remove_closed_day_v1` lehnt Quelle `ai` mit `not_for_usta` ab); das macht die Person unter Einstellungen.

Im Chat-Speicher des Tabs steht eine Karte mit ihrem Vorschlag (Wochentage und Zeiten, Tag und Anlass oder Pause) und ihrem Stand; keine Person, kein Kunde.

## Statistiken im Chat

`POST /api/agent/stats/chat`: Inhaber und Admin (wer heute Umsätze sieht), Bereich offen, Modell an. Auf der Seite **Statistiken** antwortet Usta in Statistiken; anderswo geht eine Frage dorthin, wenn sie danach klingt (Umsatz, aber nicht Umsatzsteuer, meistverkauft, Bestseller, Bestellwert, Stoßzeit, „am meisten los“, Statistik, „wie lief … Woche/Monat“; `isStatsQuestion`); dieselben Ausnahmen wie bei den Öffnungszeiten (Sortiment, Seite Belege, eine genannte Bestellung). Nur lesen, keine Karten.

Werkzeuge (höchstens drei Modellaufrufe):

- `revenue {from, to, groupBy: none|day|week|month|weekday|channel}` → `usta_stats_revenue_v1`: Bestellungen, Umsatz, Durchschnittsbestellwert, dazu wie viele Bestellungen nicht zählen und wie viel davon online noch offen ist; je Tag höchstens 93 Tage, sonst bis zwei Jahre.
- `top_products {from, to, limit}` → `usta_stats_top_products_v1`: die meistverkauften Artikel nach Stückzahl (Name wie auf der Bestellung, Groß- und Kleinschreibung egal) mit Umsatz, der Rest zusammengefasst.
- `peak_hours {from, to}` → `usta_stats_peak_hours_v1`: Bestellungen und Umsatz je Stunde und je Wochentag.

**Gezählt wie auf der Seite Statistiken** (Kachel „Umsatz“, `get_marketing_stats_v1`): nicht storniert, Zahlung weder fehlgeschlagen noch erstattet; Beträge brutto (`total_cents`); Tage in der Zeitzone des Betriebs; Kanal wie die Übersicht ihn nennt (Theke, Telefon, Kiosk, sonst Lieferung oder Abholung). SQL UH-07 prüft für mehrere Zeiträume, dass `usta_stats_revenue_v1` und `get_marketing_stats_v1` dieselben Bestellungen und denselben Umsatz liefern. Die **Übersicht** (`overviewModel.ts` `countsAsRevenue`, auch das Chef-Briefing) zählt strenger: Online-Zahlungen, die noch offen sind (weder bar noch Karte, weder bezahlt noch autorisiert), erst wenn sie bezahlt sind. Diesen Teil nennt Usta getrennt (`openOnline`, „davon online noch offen“), sodass Übersicht = Usta − offen; `apps/admin/tests/usta-stats-parity.test.mjs` zählt die Bestellungen der SQL-Fixtures mit `overviewModel.ts` und prüft genau das. Bestseller und Stoßzeiten zählen dieselben Bestellungen wie der Umsatz.

**Was das Modell sieht**: Anzahlen und Summen (Beträge fertig als „123,50 €“, Tage als „Mo 23.11.2026“, Wochen als „KW 48/2026“), Produktnamen, Stunden und Wochentage. **Nie**: eine einzelne Bestellung, eine Bestellnummer, einen Kunden, eine Adresse oder eine Notiz; die Datenbank-Funktionen geben sie nicht zurück, und `stats.ts` lässt nur seine Felder durch.

## Vorführ-Modus, Rollen, Datenschutz

- Vorführ-Modus (`docs/VORFUEHRMODUS.md`): Beträge und Umsätze bleiben sichtbar, wie in der Übersicht; Platzhalter in einer Antwort zeigt Usta maskiert (`customerDataMasked`, wie in den Bestellungen). Die Rolle Verkäufer hat kein Usta.
- Den Wissenskern liest keiner der beiden Bereiche; Zugangsdaten in einer Frage gehen nicht an das Modell (`credentialReply`); Fragen zu Zahlungsanbietern oder Rechtstexten führen in den Geführten Ablauf.

## Kosten

Erfasst als Features `agent.hours` und `agent.stats` (`record_ai_usage_v1`, Migration `202612022301`); sie zählen gegen das Monatsbudget und Ustas Tagesbudget wie die anderen Bereiche (`kitchen_agent_budget_allows_v1` zählt `agent.%`).

## Was noch nicht geht (spätere Stufen)

Abweichende Zeiten an einem einzelnen Tag (nur ganz geschlossen), eine Zeitzone je Betrieb in den Karten (der Chat rechnet in Europe/Berlin, wie alle Betriebe heute), Statistiken je Produktkategorie, ein Diagramm im Chat.
