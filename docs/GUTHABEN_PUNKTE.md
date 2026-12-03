# Guthaben und Punkte

Stand: 24.10.2026 (Plan Phase E, E3). Migrationen: `supabase/migrations/202610241701_extended_rewards.sql` (Konten, Admin-Lesen, Aktions-Prioritäten), `supabase/migrations/202610241703_price_run_rewards.sql` (Schritt 9 im Preislauf, Bestellung), `supabase/migrations/202610241802_cart_promotions_priority.sql` (Prioritäten nach der Handynummer-Bestätigung wiederhergestellt). Admin: Marketing → Aktionen & Coupons, Bereich „Guthaben“ (`apps/admin/src/PromotionSettings.tsx`, `apps/admin/src/promotionModel.ts`), Bestelldetail (`apps/admin/src/useLiveOrders.ts`, `apps/admin/src/orderModel.ts`). Tests: `supabase/tests/extended_rewards/run.sh`, `node --test apps/admin/tests/promotions.test.mjs apps/admin/tests/order-vat.test.mjs`.

## Guthaben-Konto

Jedes Kundenkonto eines Restaurants kann Guthaben haben. Es ist ein Konto mit Buchungen in `customer_credit_entries`:

| Art (`kind`) | Betrag | Wer schreibt |
|---|---|---|
| `grant` | positiv: Guthaben gutgeschrieben (z. B. Kulanz, später eine Empfehlungsprämie) | Service-Role |
| `adjustment` | positiv oder negativ: Korrektur | Service-Role |
| `redemption` | negativ: was eine Bestellung mit Guthaben bezahlt hat, mit Bestellung, Anteil an der Liefergebühr (`delivery_cents`) und Bestellzeilen (`allocations`); höchstens eine je Bestellung | nur das Bestell-RPC |

Der Stand ist die Summe der Buchungen (`customer_credit_balance`). Eine Einlösung zählt, solange ihre Bestellung weder storniert noch erstattet ist: Eine stornierte Bestellung (auch eine unbezahlt abgelaufene, `expire_unpaid_online_orders_v1`) oder eine Erstattung gibt das Guthaben sofort zurück. Eine fehlgeschlagene Online-Zahlung gibt es nicht zurück: Der Anbieter kann sie noch spät bestätigen (`apply_checkout_event_v2`, Hinweis „Zahlung spät bestätigt“), und Guthaben ist Geld und darf nie zweimal ausgegeben werden. Es bleibt reserviert, bis die Bestellung storniert wird oder abläuft. So bringt eine späte Bestätigung den Stand nie unter 0; die Einlösung war die ganze Zeit verrechnet. Ein Stand unter 0 (nach einer Korrektur) wird nicht verrechnet.

Gäste haben kein Guthaben. Fremdschlüssel `(tenant_id, …)`: Keine Buchung zeigt auf Kunden oder Bestellungen eines anderen Restaurants.

**Rechte.** Inhaber, Admins und Mitarbeitende lesen die Buchungen ihres Restaurants, ein Kunde die seines eigenen Kontos; Küche und Fahrer keine. Die interne Notiz (`note`) liest kein Client (Spaltenrechte), nur die Service-Role. Über die API schreibt niemand; Gutschriften kommen bisher nur über die Service-Role (später z. B. aus den Empfehlungen, Phase C).

## Im Preislauf (Schritt 9)

Der Preislauf `price_cart` (`docs/PREISBERECHNUNG.md`) verrechnet das Guthaben als Schritt 9, nach allen Aktionen, dem Coupon und dem Lieferkosten-Rabatt, vor dem Endpreis:

- Es bezahlt, was von der Bestellung übrig ist, höchstens den Stand des Kontos. Reicht es, kostet die Bestellung 0 €; der Rest bleibt auf dem Konto.
- Es wird im Verhältnis dessen, was von jeder Zeile und der Liefergebühr übrig ist, auf sie verteilt (ganze Cent nach größtem Rest, Zeilen vor der Gebühr) und wie ein Rabatt abgezogen: Die Zeilen tragen es in `discountCents`, die Gebühr in `deliveryDiscountCents`. So rechnen MwSt.-Aufteilung, Bestellung und Belege wie bei den Aktionen.
- Die Antwort nennt es in `discounts` als eigene Zeile nach den Aktionen (`{"promotionId": null, "source": "credit", "label": "Guthaben", "type": "credit", …}`) und in `credit`: `{"balanceCents", "appliedCents"}` (Stand vor dieser Bestellung, angerechnet), bei Gästen `null`.
- Das Guthaben wird immer angerechnet; der Kunde wählt es nicht ab.

Der Shop zeigt die Zeile „Guthaben −5,00 €“ wie jede Rabattzeile des Angebots, an der Kasse und im Warenkorb. Er rechnet nichts selbst.

## Bestellung

`create_public_order_v2` sperrt vor dem Preislauf die Kundenzeile, wenn das Konto Guthaben-Buchungen hat (wie bei einer Treueprämie). Zwei gleichzeitige Bestellungen desselben Kontos verrechnen das Guthaben so nacheinander; die zweite sieht die Einlösung der ersten. Nach dem Preislauf schreibt es die Einlösung (`redemption`, ganzer Betrag negativ) und für das Guthaben keine Zeile in `promotion_redemptions`. `orders.discount_cents` enthält das Guthaben; `total_cents = subtotal_cents + delivery_fee_cents - discount_cents` bleibt.

- Zahlt das Guthaben alles, gilt wie bisher: Online-Zahlung mit 0 € wird abgelehnt (`zero_total_online_payment`), bar geht.
- Ist das Guthaben seit dem Angebot weg (z. B. in einer anderen Bestellung verbraucht), kostet die Bestellung mehr als angezeigt und wird mit `price_changed` abgelehnt; der Shop holt ein neues Angebot (`docs/PREISBERECHNUNG.md`).
- `order_discounts` nennt das Guthaben als „Guthaben“ nach den Aktionen und dem Coupon: in der Bestell-E-Mail und im Kundenkonto unter „Meine Bestellungen“. Das Admin-Bestelldetail liest die Einlösung aus `customer_credit_entries` und zeigt sie ebenso.

**Steuer.** Das Guthaben wird als Preisnachlass verrechnet: Das passt für Guthaben, das der Betrieb verschenkt (Kulanz, Prämie). Guthaben, das ein Kunde kauft (Wertgutschein gegen Geld), wäre ein Zahlungsmittel und kein Rabatt; das ist nicht gebaut.

## Admin

Unter Marketing → Aktionen & Coupons steht der Bereich „Guthaben“, nur zum Lesen: das offene Guthaben aller Konten und je Konto mit Stand ungleich 0 Name, Stand, Anzahl der Buchungen und die letzte Buchung (`get_customer_credit_v1(tenant)`, Inhaber und Admins, höchstens 200 Konten, größter Stand zuerst). Gutschreiben, Korrigieren und Auszahlen gibt es dort nicht.

## Punkte (vorbereitet)

`customer_point_entries` ist das Punkte-Konto eines Kundenkontos, vorbereitet für ein späteres Punkteprogramm: `earn` (positiv), `redeem` und `expiry` (negativ), `adjustment`, optional mit Bestellung und interner Notiz. Gleiche Rechte wie beim Guthaben, auch die Notiz liest kein Client. Noch sammelt und verrechnet nichts Punkte, und der Preislauf liest die Tabelle nicht. Das Treueprogramm bleibt die Stempelkarte (`docs/TREUEPROGRAMM.md`).

## Offene Fragen an den Inhaber

Diese Punkte bleiben beim heutigen Verhalten, bis der Inhaber entscheidet:

- **Kombination:** Guthaben wird immer nach allen Rabatten angerechnet und mit allem kombiniert; die Kombinationsregeln der Aktionen (`docs/AKTIONEN_COUPONS.md`) bleiben, wie sie sind.
- **Erstattung:** Eine erstattete oder stornierte Bestellung gibt das ganze verrechnete Guthaben zurück. Teilerstattungen und „Erstattung als Guthaben“ gibt es nicht.
- **Ablauf und Abwahl:** Guthaben läuft nicht ab und wird immer angerechnet.

## Tests

`supabase/tests/extended_rewards/run.sh` (Container ohne Netz, Fixtures von `supabase/tests/promotions`): ER-01 Rechte und Funktionen, ER-02 Einschränkungen, ER-03 Angebot mit Guthaben (Aufteilung, MwSt., Gäste), ER-04 Guthaben über dem Bestellwert, nach Aktionen, negativer Stand, ER-05 Bestellung, Einlösung, Rückgabe bei Storno und Erstattung, Reservierung bei fehlgeschlagener Zahlung, ER-06 Liefergebühr, 0 € online, `price_changed`, ER-07 wer liest, ER-08 Admin-Lesen, ER-09 Punkte ändern nichts, ER-14 (`03_concurrency.sh`) zwei gleichzeitige Bestellungen eines Kontos. ER-10 bis ER-13 prüfen Aktions-Prioritäten und Menü-Preismodi. ER-15: fehlgeschlagene Zahlung, zweite Bestellung ohne Guthaben, späte Bestätigung, Stand bleibt 0 €.
