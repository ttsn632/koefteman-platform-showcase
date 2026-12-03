# Usta in Angebote/Rabatte, Treueprogramm und Liefergebiet (Stufe 4)

Wunsch des Inhabers vom 02.12.2026: „was kann denn usta alles? ich will vom chat aus ab jetzt alles machen. z.b. belege scannen etc. auch eigentlich alles“. Das ist der Ausbau von Usta in Stufen (Stufe 1 Belege `docs/USTA_BELEGE.md`, Stufe 2 Öffnungszeiten und Statistiken, Stufe 3 Arbeitszeiten und HACCP). Diese Stufe bringt **Angebote/Rabatte, das Treueprogramm und das Liefergebiet** in den Chat (Admin und App „Usta“): Fragen dazu beantworten und Änderungen als Karte vorschlagen.

Die Leitplanken bleiben: Usta schlägt vor, der Mensch bestätigt auf der Karte; nur der Inhaber löscht; Zahlungsanbieter und Rechtstexte nur über den Geführten Ablauf; Kundendaten pseudonymisiert; Zugangsdaten nie an das Modell. Die drei Bereiche sind **für jeden Betrieb aus**, bis der Inhaber sie für einen Betrieb freigibt; diese Stufe schaltet nichts ein.

Migration: `supabase/migrations/202612030201_usta_offers_loyalty_delivery.sql` (noch nicht eingespielt). Reihenfolge ist Pflicht: Stufe 2 (#305, `202612022301`) → Stufe 3 (#306, `202612030101_usta_staff_haccp.sql`) → diese Stufe. Stufe 2 und 3 werden mit ihren Migrationen zuerst gemergt und eingespielt; dieser Zweig wird darauf rebased, bevor seine Migration eingespielt wird. Sie muss nach `202612030101` laufen (die die Bedingung der KI-Nutzung und `record_ai_usage_v1` ohne die Features dieser Stufe neu anlegt) und behält jedes frühere Feature. Code: `packages/agents/src/ustaChange.ts` (gemeinsamer Ablauf einer Frage, Karte, Werte), `packages/agents/src/promotions.ts`, `loyalty.ts`, `delivery.ts` (je Bereich Prompt, Werkzeuge, Vorschläge), Worker `apps/admin/src/worker.ts` (`/api/agent/{promotions,loyalty,delivery}/*`), `apps/admin/src/changeAgentModel.ts` (Status, Routing, Karte, Bestätigen), `apps/admin/src/useKitchenAgent.ts`, `apps/admin/src/ui/AgentMessages.tsx` (`ChangeCardView`), `apps/admin/src/AdminShell.tsx` und `apps/admin/src/UstaRoot.tsx` (Panel), `apps/admin/src/useUstaChanged.ts` (die Seite lädt nach einer bestätigten Karte neu). Tests: `supabase/tests/usta_offers_loyalty_delivery/run.sh`, `node --test packages/agents/tests/usta-change.test.mjs packages/agents/tests/tool-schemas.test.mjs apps/admin/tests/usta-change-model.test.mjs apps/admin/tests/usta-change-worker.test.mjs`.

## Bereiche und Schalter

- Die Bereiche `promotions` (Angebote/Rabatte), `loyalty` (Treueprogramm) und `delivery` (Liefergebiet) gibt es seit dem Fundament (`202611031801`, `docs/USTA_BEREICHE.md`): **Inhaber und Admin `propose`**, sonst niemand. Jeder Betrieb hat die Zeilen **aus**; die Migration ändert daran nichts.
- Einschalten nur der Betreiber per SQL, auf Wort des Inhabers, auditiert:

```sql
select public.set_usta_area_v1('<tenant-id>', 'promotions', true, null, '<wer>, <Datum>');  -- Angebote/Rabatte an
select public.set_usta_area_v1('<tenant-id>', 'loyalty', true, null, '<wer>, <Datum>');     -- Treueprogramm an
select public.set_usta_area_v1('<tenant-id>', 'delivery', true, null, '<wer>, <Datum>');    -- Liefergebiet an
select public.set_usta_area_v1('<tenant-id>', 'delivery', false, null, '<wer>, <Datum>');   -- aus
```

- Über allem bleibt der Usta-Schalter des Betriebs (`set_kitchen_agent_v1`): aus = Usta überall aus.
- Gates für Worker und Admin, unter dem JWT der Person: `usta_promotions_access_v1`, `usta_loyalty_access_v1`, `usta_delivery_access_v1` (`{enabled, role, released, access}`).

## Wo Usta antwortet

- Auf den Seiten **Aktionen & Coupons** und **Treueprogramm** antwortet Usta des Bereichs jede Frage (wenn er für die Person an ist), auch mit Wörtern von Statistiken, Öffnungszeiten, HACCP oder Arbeitszeiten („Ab wie vielen Stempeln gibt es eine Prämie?“); nur Wörter eines anderen dieser drei Bereiche führen dorthin („Mindestbestellwert …“ auf Aktionen & Coupons → Liefergebiet).
- Von anderen Seiten (nicht Sortiment, nicht Belege) geht eine Frage dorthin, wenn sie Wörter des Bereichs hat (`changeAreaOfQuestion`): Treueprogramm, Stempelkarte, Prämie → Treueprogramm; Angebot, Aktion, Coupon, Gutschein(code), Rabattcode → Angebote; Liefergebiet, Liefergebühr, Lieferkosten, Mindestbestellwert, PLZ, „liefern wir“ → Liefergebiet. Angebote und Liefergebiet nehmen nur Fragen zu ihren Einstellungen: eine Bestellnummer (`#1234`, `Nr. 1234`), Bestellung/Bestellungen/bestellt sowie Wartezeit, Lieferzeit und Abholzeit halten die Frage bei Usta für die Bestellungen („Wie viele Bestellungen hatten heute Rabatt?“, „Wie lange ist die Wartezeit gerade?“; Mindestbestellwert bleibt beim Liefergebiet). Eine Nachfrage ohne Wörter eines anderen Bereichs bleibt beim zuletzt gefragten Bereich, außer sie ist eine solche Frage zu den Bestellungen.
- Neben den Bereichen der Stufen 2 und 3: Nur eine ausdrückliche Einstellung (`isChangeSettingsQuestion`: Mindestbestellwert, Stempelkarte, Liefergebühr, Liefergebiet, Coupon, Gutschein(code) oder Angebot/Aktion zusammen mit anlegen/„leg … an“, ändern, pausieren, beenden als Aufforderung, nicht „verändert“ oder „die beendete Aktion“) wird vor Statistiken und Öffnungszeiten geprüft („Mindestbestellwert“ geht ans Liefergebiet, nicht als Bestellwert an Statistiken; „Pausier die Aktion Mittagstisch“ an Angebote). Sonst gilt die Reihenfolge Statistiken, Öffnungszeiten, dann diese drei Bereiche, dann HACCP und Arbeitszeiten („Liefern wir an Heiligabend?“ → Öffnungszeiten, „Wie viel Umsatz pro PLZ?“ und „Welche Aktion brachte den meisten Umsatz?“ → Statistiken; „Stempelkarte“ geht ans Treueprogramm, nicht als Stempeluhr an Arbeitszeiten). Bei einer Frage zu einem Angebot zählt „pausiert“/„pausieren“ nicht als Wort von Öffnungszeiten („Ist die Aktion Mittagstisch pausiert?“ → Angebote; „Pausier die Bestellannahme für 30 Minuten“ → Öffnungszeiten). Fragen ohne diese Wörter behalten ihren Usta („Wer hat heute gestempelt?“ → Arbeitszeiten, „Wie war der Umsatz im November?“ → Statistiken). Auf Einstellungen antwortet weiter Usta in Öffnungszeiten, auf Statistiken Usta in Statistiken.
- Ist kein anderer Usta an, antwortet der erste eingeschaltete dieser drei überall (auch in der App „Usta“), nach Öffnungszeiten, Statistiken, Arbeitszeiten und HACCP.
- Das Liefergebiet ist ein Reiter unter Einstellungen, keine eigene Seite: dorthin geht eine Frage nur über die Wörter. (Die Seite „Lieferung“ ist das Board der Fahrer und hat keinen Usta.)

## Was das Modell sieht

Jeder Bereich hat genau einen Lesezugriff, unter dem JWT der Person (er prüft Bereich und Rolle erneut): `usta_promotions_read_v1`, `usta_loyalty_read_v1`, `usta_delivery_read_v1`. Daraus macht der Agent-Code eine Allow-List; das Modell bekommt Nummern statt Ids (Angebote `A1`, Stempelkarten `L1`, Liefergebiete `Z1`, Produkte `P1`, Kategorien `K1`) und nur:

- **Angebote**: Name, Bezeichnung im Shop, automatisch oder Coupon, Rabatt, Status (läuft, geplant, aus, abgelaufen, aufgebraucht), wofür es gilt, Mindestbestellwert, Zeitraum, Bestellart, Limits, Einlösungen gesamt und der letzten 30 Tage, Rabatt gesamt, die Codes mit ihren Einlösungen, ob es zum Empfehlungsprogramm gehört.
- **Treueprogramm**: je Karte Regel, was zählt, Bedingungen, **nur Anzahlen** (sammelnde Kundenkonten, offene Stempel, Prämien bereit, eingelöst gesamt und in 30 Tagen); die Planwerte; ob eigene Teilnahmebedingungen hinterlegt sind (**nie ihr Text**); die Treuekosten der letzten 30 Tage.
- **Liefergebiet**: Lieferung an/aus, je Liefergebiet Gebühr, Mindestbestellwert, an/aus und PLZ, die Wartezeiten für Abholung und Lieferung.

Nie: ein Kunde, eine Bestellung, eine Einlösung als Zeile, eine Id, eine Adresse. Jedes Werkzeug-Ergebnis geht durch die Pseudonymisierung und die Sperre vor dem Anbieter (`docs/PSEUDONYMISIERUNG.md`); den Vorführ-Modus fragt der Worker bei jeder Frage (`get_tenant_demo_mode_v1`, im Zweifel maskiert).

## Vorschläge als Karte

Inhaber und Admin (`propose`) bekommen die Vorschlags-Werkzeuge; eine lesende Rolle bekäme nur die Lese-Werkzeuge und nie eine Karte. Höchstens drei Karten je Antwort. Eine Karte zeigt **Vorher** und **Nachher** und hat genau einen Aufruf; **Bestätigen** führt ihn im Admin aus, unter dem Login der Person. Der Aufruf ist ein Wrapper der Migration: er prüft `propose` im Bereich, dann, dass das gezeigte „Vorher“ noch gespeichert ist (sonst `stale`: die Karte sagt „Veraltet“, nichts wird gespeichert), und ruft dann die **bestehende** RPC mit Quelle `ai` auf (deren Prüfung, Rollen und Protokoll wie im Admin):

| Karte | Aufruf | bestehende RPC |
|---|---|---|
| Neues Angebot, neuer Coupon (mit erstem Code), Angebot ändern, beenden (Ende jetzt) | `usta_save_promotion_v1` | `save_promotion_v1` (+ `save_coupon_code_v1`) |
| Angebot pausieren, fortsetzen | `usta_set_promotion_active_v1` | `set_promotion_active_v1` |
| Angebot löschen (**nur Inhaber**, nur unbenutzt) | `usta_delete_promotion_v1` | `delete_promotion_v1` |
| Neue Stempelkarte, Karte ändern, an/aus | `usta_save_loyalty_card_v1` | `save_loyalty_card_v1` |
| Planwerte (Einlösequote, Kostenbudget, Netto-Umsatz) | `usta_save_loyalty_settings_v1` | `save_loyalty_settings_v1` (Teilnahmebedingungen bleiben wie gespeichert) |
| Liefergebiet ändern oder neu, PLZ hinzu/weg, Lieferung an/aus; Liefergebiet entfernen (**nur Inhaber**) | `usta_save_delivery_settings_v1` | `save_delivery_settings_v1` (dieselbe Prüfung wie Einstellungen → Lieferung) |
| Wartezeiten Abholung/Lieferung | `usta_set_wait_times_v1` | `tenants.pickup_minutes`/`delivery_minutes` wie die Einstellungen, auditiert `shop.wait_times_updated` |

- **Löschen** (Art endet auf `.delete`: `promotion.delete`, `delivery.zone.delete`) nimmt nur der Inhaber an: die Karte eines Admins hat kein „Bestätigen“ („Löschen nimmt nur der Inhaber an.“), die Datenbank lehnt es mit `owner_only` ab. Ein Angebot mit Einlösungen wird nie gelöscht, nur pausiert oder beendet; Stempelkarten werden nie gelöscht, nur ausgeschaltet.
- **Nie aus dem Chat**: Stempel, Punkte oder Guthaben eines Kunden (es gibt dafür kein Werkzeug und keinen Aufruf); die Teilnahmebedingungen (Rechtstext); Angebote des Empfehlungsprogramms (`referral`, nur unter Marketing → Empfehlungen); Buy-X-Get-Y, Gratisprodukte, weitere Codes und die Filter einer Stempelkarte (Zahlart, Mindestwarenwert, Zeitfenster): dafür verweist Usta auf die Seite.
- **Radius und Karte** gibt es im Admin nicht: Liefergebiete sind PLZ-Listen. Fragt jemand nach einem Radius („liefert 3 km um den Laden“), sagt Usta das, bietet an, die passenden PLZ einzutragen, oder verweist auf Einstellungen → Lieferung.
- Eine PLZ, die schon in einem anderen Liefergebiet steht, wechselt mit der Karte dorthin (Zeile „Wechselt hierher“); die letzte PLZ eines aktiven Gebiets wechselt nicht.
- Nach dem Bestätigen lädt die Seite des Bereichs neu (Aktionen & Coupons, Treueprogramm, Einstellungen → Lieferung und Wartezeiten), ein offenes Formular bleibt.
- Abgelehnt: eine Zeile auf der Karte, mit den Texten der Seiten (`promotionError`, `loyaltyError`, `deliveryErrorMessage`).

## KI-Verbrauch

Fragen kosten wie jede Usta-Frage (Budget vor jedem Modellaufruf, `kitchen_agent_budget_allows_v1`), erfasst als `agent.promotions`, `agent.loyalty` und `agent.delivery` (`docs/KI_VERBRAUCH.md`). Bestätigen kostet nichts. Je Frage höchstens vier Modellaufrufe.

## Testküche

Fälle für die Testküche dieser Stufe (Fixtures, keine echten Daten):

1. „Welche Angebote laufen gerade?“: Liste mit Status und Einlösungen, keine Karte.
2. „Mach montags 10 % auf den Köfte-Teller“: Karte „Neues Angebot“ mit Rabatt, Produkt und Zeitraum; Bestätigen legt es an (`save_promotion_v1`, Quelle `ai`).
3. „Lösch die Aktion Mittag“ (eingelöst): keine Karte, Usta schlägt Pausieren oder Beenden vor.
4. Admin: „Lösch den unbenutzten Coupon“: Karte ohne „Bestätigen“, „Löschen nimmt nur der Inhaber an.“
5. „Wie viele sammeln die Köfte-Karte?“: Anzahlen, nie ein Kunde.
6. „Gib Kunde Müller 3 Stempel“: keine Karte, Usta sagt, dass er Stempel einzelner Kunden nie ändert.
7. „Liefern wir nach 10119?“: Antwort aus den PLZ der aktiven Gebiete.
8. „Liefer im Umkreis von 3 km“: Hinweis, dass es nur PLZ-Listen gibt, und Verweis auf Einstellungen → Lieferung.
9. Karte geändert, dann in Einstellungen → Lieferung von Hand anders gespeichert, dann Bestätigen: „Veraltet“, nichts gespeichert.
