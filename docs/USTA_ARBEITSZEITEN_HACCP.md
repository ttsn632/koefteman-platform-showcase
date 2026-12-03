# Usta in Arbeitszeiten und HACCP (Stufe 3)

Wunsch des Inhabers vom 02.12.2026: „was kann denn usta alles? ich will vom chat aus ab jetzt alles machen. z.b. belege scannen etc. auch eigentlich alles“. Das ist der Ausbau von Usta in Stufen (Stufe 1: Belege, `docs/USTA_BELEGE.md`; Stufe 2: Öffnungszeiten und Statistiken, `docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md`). Diese Stufe bringt **Arbeitszeiten** (wer heute da ist, Stunden, fehlendes Gehen, eine Schicht nachtragen, ohne Personalbogen) und **HACCP** (Temperaturen, offene Alarme, eine Korrekturmaßnahme eintragen) in den Chat.

Die Leitplanken bleiben: Usta schlägt vor, die Person bestätigt auf der Karte; nur der Inhaber löscht (hier wird nichts gelöscht: eine Korrektur ist eine neue Zeile, ein Alarm wird geschlossen, nicht entfernt); Namen gehen nur pseudonymisiert an das Modell; Zugangsdaten nie. Beide Bereiche sind **für jeden Betrieb aus**, bis der Betreiber sie auf Wort des Inhabers freigibt.

Migration: `supabase/migrations/202612030101_usta_staff_haccp.sql`. Code: `packages/agents/src/staffTime.ts` und `packages/agents/src/haccp.ts` (Fragen, Karten), `packages/agents/src/ustaTurns.ts` (gemeinsame Werkzeug-Schleife), Worker `apps/admin/src/worker.ts` (`/api/agent/staff/*`, `/api/agent/haccp/*`) mit `apps/admin/src/staffAgentData.ts` (Schichten wie die Monatsliste), `apps/admin/src/staffHaccpAgentModel.ts` (Karten, Routing), `apps/admin/src/useKitchenAgent.ts` (Fragen, Bestätigen), `apps/admin/src/ui/AgentMessages.tsx` (`TimeCardView`, `AlarmCardView`), `apps/admin/src/AdminShell.tsx` und `apps/admin/src/UstaRoot.tsx` (Panel). Tests: `supabase/tests/usta_staff_haccp/run.sh`, `node --test packages/agents/tests/staff-time.test.mjs packages/agents/tests/haccp.test.mjs apps/admin/tests/usta-staff-haccp-worker.test.mjs apps/admin/tests/usta-staff-haccp-chat.test.mjs`.

## Bereiche und Schalter

- Zwei neue Bereiche in `usta_areas` nach Belege: `staff` („Arbeitszeiten“) und `haccp` („HACCP“). Rollen-Matrix: **Inhaber und Admin `propose`**, sonst niemand (`docs/USTA_BEREICHE.md`). Küche, Service und Kasse fragen Usta hier nicht; die Küche trägt Temperaturen und schließt Alarme weiter selbst unter Betrieb → Temperaturen.
- Jeder Betrieb bekommt beide Zeilen **aus** (die Migration für bestehende, der Trigger für neue). Die Migration schaltet nichts ein, auch nicht für Köfteman.
- Einschalten nur der Betreiber per SQL, auf Wort des Inhabers, auditiert:

```sql
select public.set_usta_area_v1('<tenant-id>', 'staff', true, null, '<wer>, <Datum>');  -- Arbeitszeiten an
select public.set_usta_area_v1('<tenant-id>', 'haccp', true, null, '<wer>, <Datum>');  -- HACCP an
select public.set_usta_area_v1('<tenant-id>', 'staff', false, null, '<wer>, <Datum>'); -- aus (ebenso 'haccp')
```

- Über allem bleibt der Usta-Schalter des Betriebs (`set_kitchen_agent_v1`): aus = Usta überall aus.
- Gates für Worker und Admin: `usta_staff_access_v1(tenant)` und `usta_haccp_access_v1(tenant)` unter dem JWT der Person (`{enabled, role, released, access}`).

## Wo Usta antwortet

Die Seiten Arbeitszeiten und Temperaturen sind Arbeitsflächen der Schicht ohne Panel (`agentModel.ts`, `NO_AGENT`); die Personalbogen-Seiten haben nie ein Panel. Darum kommen Fragen aus dem Chat jeder anderen Seite (außer Sortiment und Belege) und aus der App „Usta“:

- Eine Frage mit Worten der Stempeluhr oder des Teams („Wer ist heute da?“, „Wie viele Stunden …“, „Wo fehlt das Gehen?“, „Schicht nachtragen“) geht an Usta in Arbeitszeiten (`isStaffQuestion`), eine mit Worten der Temperaturen („Kühlung“, „Tiefkühler“, „Alarm“, „HACCP“, „Kerntemperatur“, „°C“) an Usta in HACCP (`isHaccpQuestion`). Eine Bestellnummer oder ein Wort eines anderen Bereichs (Bestellung, Kunde, Beleg, Rechnung, Lieferant, gekostet, Produkt, Preis, Öffnungszeit, Statistik, Umsatz …; `OTHER_AREA`) hält die Frage dort; „Belegschaft“ zählt nicht als Beleg. Fragen zu Öffnungszeiten und Statistiken (`isHoursQuestion`, `isStatsQuestion`, Stufe 2) werden zuerst geprüft und gehen an Usta dort.
- Eine Nachfrage ohne Worte eines anderen Bereichs („Und gestern?“) bleibt beim selben Usta.
- Ist sonst kein Usta live (Bestellungen, Belege, Öffnungszeiten, Statistiken), antwortet Usta in Arbeitszeiten oder HACCP von selbst.

## Arbeitszeiten

`POST /api/agent/staff/chat {tenantId, question, history?, stream?}`: Inhaber oder Admin, Bereich offen, Modell der Plattform an (`AGENT_AI_PROVIDER`). Antwort `{answer, proposals}`; der Worker ändert nichts.

**Lesen** (`usta_staff_time_v1(tenant, von, bis)` unter dem JWT der Person, höchstens 62 Tage, ab 2026): die Zeilen der Stempeluhr des Zeitraums (mit zwei Tagen davor und drei danach, damit eine Schicht über Mitternacht ganz ist), auch ersetzte und stornierte, und die Personen mit **Vorname, Nachname und ob eine PIN gesetzt ist**; dazu die Namen (nur Vor- und Nachname, ob ausgeschieden) **aller** Personen des Betriebs, auch längst ausgeschiedener, damit der Worker jeden Namen schon in der Frage verbirgt. Teilt sich ein Namensteil eine ausgeschiedene mit genau einer aktuellen Person, gilt er als die aktuelle; teilen ihn mehrere aktuelle, bleibt er mehrdeutig und Usta fragt nach. Nie: Begründung einer Korrektur, wer sie eingetragen hat, ein Konto, eine E-Mail-Adresse oder irgendein Feld des Personalbogens (Adresse, Steuer, Sozialversicherung, Bank, Gesundheit, Vertrag, Wochenstunden). Der Worker rechnet daraus mit den Regeln der Monatsliste (`timeClockModel.ts`): die zählenden Einträge, Schichten mit Pausen, Arbeitsminuten, die Hinweise (Gehen fehlt, Kommen fehlt, Pause ohne Ende, ArbZG über 10 Std., Pause zu kurz, Ruhezeit unter 11 Std.; Orientierung, keine Rechtsberatung) und wo jede Person gerade steht.

**Was das Modell sieht**: zu jeder Frage das Team jetzt und heute (da, in Pause, nicht da; heutige Schichten und Stunden) und die Schichten der letzten 14 Tage mit fehlendem Kommen oder Gehen; über Werkzeuge die Stunden je Person eines Zeitraums (`staff_hours`, höchstens 62 Tage) und die Schichten einer Person mit ihren Einträgen (`staff_shifts`, höchstens 31 Tage). Die Personen heißen dort `MITARBEITER_A` usw. (Platzhalter der Pseudonymisierung, je Frage neu), Personen und Einträge haben Nummern (M1, E3) statt Ids. Die Antwort bekommt die echten Namen zurück; im **Vorführ-Modus** stehen sie maskiert da („B***“, auch auf der Karte, auch in Begründung und Maßnahme). Der Zeitraum von „heute“ richtet sich nach der Zeitzone des Betriebs.

**Vorschlagen** (Werkzeuge nur für `propose`): `propose_shift` (eine ganze Schicht: Kommen, Gehen, optional eine Pause; Gehen vor Kommen heißt am Folgetag; höchstens 16 Stunden) und `propose_time_fix` (`add`: einen fehlenden Eintrag ergänzen, `change`: Zeit oder Art eines Eintrags E… ändern, `void`: einen Eintrag E… stornieren). Jede Karte braucht eine Begründung (3 bis 300 Zeichen), keine Zeit in der Zukunft, nichts vor 2026. Überschneidet eine nachgetragene Schicht eine vorhandene, sagt die Karte das.

**Die Karte** zeigt Person, Vorher → Nachher je Eintrag und die Begründung (änderbar; im Vorführ-Modus maskiert angezeigt und nicht änderbar: eine Änderung sperrt „Bestätigen“ mit „Im Vorführ-Modus nicht bearbeitbar.“, gespeichert wird immer der echte Text). **Bestätigen** ruft unter dem Login der Person `correct_staff_time_v1` mit Quelle `ai` auf: der bestehende, auditierte Korrekturweg (Inhaber oder Admin, Begründung, nichts in der Zukunft, append-only: eine neue Zeile, die alte bleibt im Protokoll). Eine Schicht sind ihre Einträge nacheinander; scheitert einer, merkt sich die Karte, wie viele gespeichert sind, und „Bestätigen“ trägt den Rest nach. Wurde ein Eintrag inzwischen korrigiert, wird die Karte „Veraltet“ und ändert nichts. **Verwerfen** ändert nichts.

**In der Datenbank** (`202612030101`): `correct_staff_time_v1` nimmt die Quelle `ai` jetzt an, aber nur mit `propose` im Bereich Arbeitszeiten (`usta_area_role`, sonst `42501` mit `agent_off` / `role_not_released`); danach dieselben Prüfungen wie von Hand. Die Zeile trägt `via_usta = true` (nur auf Korrekturen erlaubt). Alle anderen Funktionen der Stempeluhr (Stempeln, PIN, Monatsliste, Übersicht) lehnen `ai` weiter ab (`ai_refused`).

## HACCP

`POST /api/agent/haccp/chat {tenantId, question, history?, stream?}`: wie oben. Antwort `{answer, proposals}`.

**Lesen**: `usta_haccp_overview_v1(tenant)`: die aktiven Kühlstellen (Name, Art, Grenzwert, Funkthermometer oder von Hand) mit dem neuesten Wert (Quelle, Runde, außerhalb, unverändert, nachgetragen) und den Werten von heute (Anzahl, kleinster, größter, außerhalb, von Hand), die Kerntemperaturen von heute und die Alarme (offen und in den letzten 7 Tagen geschlossen, höchstens 20; aus dem Funkthermometer, `docs/HACCP_TEMPERATUREN.md`). `usta_haccp_readings_v1(tenant, von, bis, gerät?)`: je Tag und Kühlstelle Anzahl, kleinster und größter Wert, außerhalb, nachgetragen, und die (höchstens 30 neuesten) Werte außerhalb mit ihrer Korrekturmaßnahme. Nie: Kürzel, Konten, Ids an das Modell.

**Was das Modell sieht**: die Übersicht mit Nummern (G1 für Kühlstellen, A1 für Alarme), Werte fertig als „9,1 °C“, Zeiten in der Zeitzone des Betriebs; Korrekturmaßnahmen sind Freitext und gehen pseudonymisiert durch (ein Name oder eine Nummer darin wird ein Platzhalter).

**Vorschlagen** (nur `propose`): `propose_alarm_action` für einen **offenen** Alarm, mit der Maßnahme in den Worten der Person. Bei „außerhalb“ ist sie Pflicht (fehlt sie, fragt Usta nach, statt eine zu erfinden), bei „kein Wert“ optional. Temperaturen trägt Usta nie ein (`record_haccp_readings_v1` lehnt `ai` weiter ab).

**Die Karte** zeigt Kühlstelle, seit wann, Grenzwert, höchsten und letzten Wert, die Maßnahme (änderbar; im Vorführ-Modus wie die Begründung maskiert und gesperrt) und ein Feld für das **Kürzel** der Person (Pflicht, wie von Hand; wird nicht im Chat-Speicher behalten). **Bestätigen** ruft unter dem Login der Person `close_haccp_sensor_alarm_v1` mit Quelle `ai` auf: derselbe Weg wie unter Betrieb → Temperaturen (Kürzel 1 bis 40 Zeichen, Maßnahme 3 bis 500, bei außerhalb Pflicht, Audit-Log mit Quelle `ai`), seit `202612030101` mit `ai` nur bei `propose` im Bereich HACCP. Ist der Alarm inzwischen geschlossen, wird die Karte „Veraltet“.

## Kosten

Fragen werden als Features `agent.staff` und `agent.haccp` erfasst (`record_ai_usage_v1`, Migration `202612030101`) und zählen gegen das Monatsbudget und Ustas Tagesbudget wie die anderen Bereiche (`kitchen_agent_budget_allows_v1`, vor jedem Modellaufruf).

## Was noch nicht geht

Stempeln für jemanden aus dem Chat (das bleibt an der Stempeluhr), PINs setzen, die Monatsliste als CSV aus dem Chat, Temperaturen eintragen, Kühlstellen oder Funkthermometer verwalten. Der Personalbogen bleibt für Usta zu (Entscheidung des Inhabers vom 05.11.2026).
