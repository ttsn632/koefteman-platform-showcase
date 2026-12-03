# Aktionen und Coupons

Stand: 24.10.2026 (Plan Phase B, B2 bis B5; Phase E, E3 Prioritäten). Migrationen: `supabase/migrations/202610231501_promotions.sql`, `supabase/migrations/202610231801_promotion_admin.sql` (Admin), `supabase/migrations/202610231901_storefront_promotions.sql` (Angebote im Shop), Buy X Get Y und Gratisprodukt mit Auswahl `supabase/migrations/202610241301_promotions_bxgy.sql`, Prioritäten `supabase/migrations/202610241701_extended_rewards.sql` / `202610241703_price_run_rewards.sql` / `202610241802_cart_promotions_priority.sql`, „Nur mit Kundenkonto“ `supabase/migrations/202611261001_coupon_requires_account.sql`. Shop: `apps/ordering/src/cartQuote.ts`, `apps/ordering/src/CheckoutFlow.tsx`, `apps/ordering/src/RewardOffers.tsx`, `apps/ordering/src/offers.ts`, `apps/ordering/src/OfferViews.tsx`. Admin: Marketing → Aktionen & Coupons (`apps/admin/src/PromotionSettings.tsx`, `apps/admin/src/promotionModel.ts`). Tests: `supabase/tests/promotions/run.sh`, `supabase/tests/promotions_bxgy/run.sh`, `supabase/tests/promotion_admin/run.sh`, `supabase/tests/storefront_promotions/run.sh`, `supabase/tests/price_cart/run.sh`, `node --test apps/ordering/tests/cart-quote.test.mjs apps/ordering/tests/offers.test.mjs apps/admin/tests/promotions.test.mjs`.

Aktionen und Coupons sind Schritte des einen Preislaufs `price_cart` (`docs/PREISBERECHNUNG.md`). Es gibt keine zweite Rabattrechnung: Das Angebot an der Kasse (`quote_cart_v1`) und die Bestellung (`create_public_order_secure_v2`) bekommen ihre Rabatte aus derselben Funktion. Der Server ist immer die Preisautorität.

Noch nicht in diesem Stand: Studentenangebote (B6). Empfehlungen: `docs/EMPFEHLUNGEN.md` (ihre Belohnungen sind persönliche Codes von Coupon-Aktionen). Neukunden-Aktionen prüfen zusätzlich die Betrugssignale (E1, `docs/BETRUGSSIGNALE.md`).

## Datenmodell

| Tabelle | Inhalt |
|---|---|
| `promotions` | Eine Zeile je Rabattregel. `trigger`: `automatic` (gilt ohne Code) oder `coupon` (gilt nur mit einem seiner Codes). `type`: `percent_off` (`percent`), `amount_off` (`amount_cents`), `free_delivery`, `buy_x_get_y` und `free_product` (`buy_quantity`, `get_quantity`, `reward_percent`, `repeatable`, siehe „Buy X Get Y und Gratisprodukt“). Regeln: `min_order_cents` (Warenwert vor Rabatten), `starts_at` / `ends_at`, `order_types` (Abholung, Lieferung), `audience` (`all` oder `new_customers`, optional `new_customer_days`), `bundle_rule` (Menüzeilen: `exclude`, `include`, `only`), `is_combinable`, `usage_limit_total`, `usage_limit_per_customer`, `is_active`, `priority` (0 bis 100, Standard 0, siehe Kombination), `requires_account` (nur Coupons, Standard aus: „Nur mit Kundenkonto“, siehe unten). `name` ist intern, `public_label` sieht der Kunde. |
| `promotion_targets` | Produkt- und Kategoriefilter. Ohne Einschluss-Zeile gilt die Aktion für alle Zeilen; `exclude` nimmt Produkte oder Kategorien wieder heraus. Eine Kategorie umfasst ihre Unterkategorien. Ein Menü ist ein Produkt und lässt sich so ebenfalls filtern. `role`: `qualifier` (der Filter, alle Zeilen aus B2) oder `reward` (die Prämien-Auswahl von `buy_x_get_y` und `free_product`); je Rolle ein Ziel höchstens einmal. |
| `coupon_codes` | Codes einer Coupon-Aktion, gespeichert in Großbuchstaben ohne Leerzeichen, eindeutig je Restaurant. `max_uses` begrenzt einen einzelnen Code (z. B. eine Serie von Einmal-Codes). Ein Code kann nur zu einer Aktion mit `trigger = coupon` gehören. |
| `promotion_redemptions` | Was eine Bestellung bekommen hat, geschrieben nur vom Bestell-RPC: Aktion, Code, Bezeichnung und Typ zum Bestellzeitpunkt, Waren- und Lieferrabatt, welche Bestellzeilen wie viel tragen (`allocations`). |
| `order_items.discount_cents` | Anteil der Zeile an den Rabatten. `line_total_cents` bleibt der Preis vor Rabatt. |
| `orders.discount_cents` | Summe aller Rabatte (Ware und Lieferung). `total_cents = subtotal_cents + delivery_fee_cents - discount_cents`. |
| `orders.contact_email_key`, `contact_phone_key` | E-Mail in Kleinbuchstaben, Telefonnummer als Ziffern mit Ländervorwahl (`+49`, `0049`, führende `0` werden `49`). Ein Trigger hält sie bei jedem Schreiben aktuell; indiziert für die Prüfungen „Neukunde“ und „je Kunde“. |

Alle Tabellen haben `tenant_id`, RLS und zusammengesetzte Fremdschlüssel `(tenant_id, …)`. Nichts kann auf Produkte, Kategorien, Aktionen, Codes, Bestellungen oder Kunden eines anderen Restaurants zeigen. Ein Code eines anderen Restaurants wird nie gefunden: Derselbe Code in zwei Restaurants ergibt in jedem seine eigene Aktion.

**Historie bleibt.** Die Bestellung speichert Bezeichnung, Code, Typ und Beträge. Spätere Änderungen an Aktionen oder Codes ändern keine Bestellung. Eine benutzte Aktion oder ein benutzter Code lässt sich nicht löschen (Fremdschlüssel); deaktivieren geht.

**Rechte.** Inhaber, Admins und Mitarbeitende lesen Aktionen, Filter und Codes ihres Restaurants; Küche, Fahrer und Kunden nicht. Einlösungen liest, wer die Bestellung lesen darf. Schreiben dürfen Inhaber und Admins nur über die Admin-RPCs (siehe „Admin“), sonst die Service-Role. Den Rabatt einer Bestellzeile oder Bestellung kann über die API niemand ändern.

## Ablauf im Preislauf

Schritte 4, 5 und 8 von `price_cart` (`cart_promotions`):

1. **Kandidaten:** alle aktiven automatischen Aktionen im Zeitfenster, nach Priorität (höchste zuerst), dann nach Alter, dazu die Coupon-Aktion des Codes (falls einer kam).
2. **Prüfung je Kandidat**, in dieser Reihenfolge; der erste Treffer ist der Grund, warum sie nicht gilt:

| Grund | Bedeutung |
|---|---|
| `unknown` | kein aktiver Code einer aktiven Coupon-Aktion dieses Restaurants |
| `not_started`, `expired` | außerhalb von Start / Ende |
| `order_type` | gilt nicht für Abholung bzw. Lieferung |
| `needs_account` | nur für Neukunden oder ein Coupon „Nur mit Kundenkonto“ (`requires_account`), aber ohne Kundenkonto (die Bestellung lehnt ihn mit `coupon_needs_account` ab) |
| `needs_verified_phone` | nur für Neukunden, die bestätigte Handynummer wird verlangt und das Kundenkonto hat keine (`docs/HANDYNUMMER_BESTAETIGUNG.md`; die Bestellung lehnt einen solchen Code mit `coupon_needs_verified_phone` ab) |
| `not_new_customer` | es gibt schon eine Bestellung (Konto, oder Gastbestellung mit gleicher E-Mail oder Telefonnummer, auch der bestätigten Handynummer des Kontos), die weder storniert noch erstattet ist und deren Zahlung nicht fehlgeschlagen ist; oder das Kundenkonto ist älter als `new_customer_days`; oder die Person ist unter einer anderen Identität bekannt (Gmail-Alias, Telefon, Lieferadresse, Zahlungsmittel, Wegwerf-Adresse, gesperrt in der Prüfliste; `docs/BETRUGSSIGNALE.md`) |
| `reward_review` | nur für Neukunden, aber das Konto wartet in der Prüfliste (z. B. gleicher Anschluss wie ein anderes Konto kurz zuvor), `docs/BETRUGSSIGNALE.md` |
| `usage_limit` | Gesamtlimit der Aktion oder `max_uses` des Codes erreicht |
| `usage_limit_customer` | Limit je Kunde erreicht (gleiches Konto, gleiche E-Mail oder gleiche Telefonnummer) |
| `no_eligible_items` | keine Zeile, für die sie gilt |
| `min_order` | Mindestbestellwert nicht erreicht (`missingCents` nennt den fehlenden Betrag) |
| `no_delivery_fee` | Gratis-Lieferung ohne Liefergebühr (Abholung oder Gebühr 0) |
| `needs_more_items` | Buy X Get Y: weniger als X Auslöser-Stücke im Warenkorb |
| `reward_missing` | Buy X Get Y oder Gratisprodukt: kein Prämien-Stück im Warenkorb; `rewards` nennt, was der Kunde dazunehmen kann |
| `not_combinable` | eine andere Wahl gibt mehr Rabatt (siehe Kombination) |
| `no_discount` | in der gewählten Kombination bleibt nichts mehr abzuziehen |

Eine Nutzung zählt, solange ihre Bestellung weder storniert noch erstattet ist und ihre Zahlung nicht fehlgeschlagen ist (`payment_status = 'failed'`). Eine stornierte Bestellung oder eine abgelehnte Karte gibt die Nutzung also sofort zurück; eine offene Online-Zahlung (`pending`) zählt weiter, damit gleichzeitige Bestellungen kein Limit überschreiten.

3. **Kombination** (Plan 4.10, zentral in `cart_promotions`, nirgends sonst):
   - Höchstens **ein Code** je Bestellung (`couponCode` ist ein einzelner Text).
   - **Menüs haben ihren eigenen Preis:** Menüzeilen sind ausgenommen, außer `bundle_rule` ist `include` oder `only`.
   - **Treueprämien** (0-€-Zeilen) werden nie rabattiert.
   - Zur Wahl stehen: jede nicht kombinierbare Aktion **allein**, alle kombinierbaren **zusammen** und, wenn eine von ihnen nicht kombinierbar ist, alle Buy-X-Get-Y- und Gratisprodukt-Angebote **zusammen** (jedes Angebot gilt für sich, siehe „Buy X Get Y und Gratisprodukt“). Es gewinnt die Wahl mit dem größten Rabatt (Ware plus Lieferung); bei Gleichstand die mit dem Coupon, dann die mit der höchsten Priorität ihrer automatischen Aktionen, dann die frühere. Ein nicht kombinierbares Buy-X-Get-Y- oder Gratisprodukt-Angebot allein steht als letzte Wahl da: Es gewinnt, wenn es allein mehr gibt als die Angebote zusammen (z. B. „Pizza 1 + 1, zweite 50 %“ gegen „Pizza kaufen → Getränk gratis“ bei 2 Pizzen und einer Cola, BX-14), bei Gleichstand gelten die Angebote zusammen. **Bekannte Grenze** (Entscheidung des Inhabers, 24.10.): Konkurrieren mehrere nicht kombinierbare Angebote um dieselben Stücke, wählt die Engine fest nach diesen Regeln, nicht immer das Maximum; andere Teilmengen der Angebote probiert sie nicht. Beispiel (BX-14): „Pizza kaufen → Getränk gratis“, „Pizza 1 + 1, zweite 50 %“ und „ab 25 € Getränk nach Wahl“ bei 2 Pizzen, einem Köfte Teller und einer Cola geben 4,50 € („1 + 1“ allein), obwohl „1 + 1“ und das Gratis-Getränk zusammen 7,00 € gäben.
   - Ein Coupon gilt also nur zusammen mit automatischen Aktionen, wenn **beide** kombinierbar sind. Sonst gewinnt der höhere Rabatt, und der andere steht mit `not_combinable` in `notApplied`.
   - Kombinierbare Aktionen wirken nacheinander auf den jeweils verbleibenden Betrag: erst automatische (nach Priorität, dann nach Alter), dann der Coupon. Beispiel 17,50 €: 10 % vor 3 € ergibt 4,75 €, 3 € vor 10 % ergibt 4,45 €.
   - **Priorität** (E3): Bei gleichem Rabatt gewinnt nach dem Coupon die Wahl mit der höheren Priorität, gleich welcher Art (allein, kombinierbar zusammen, Angebote zusammen; ohne Priorität die ältere Aktion). Eine Priorität macht nie einen kleineren Rabatt zum Gewinner; ob sie das tun soll, ist eine offene Frage an den Inhaber.
4. **Rechnen:** Prozent vom verbleibenden Betrag der berechtigten Zeilen (kaufmännisch gerundet), fester Betrag höchstens bis zu diesem Betrag. Buy X Get Y und Gratisprodukt nehmen `reward_percent` vom verbleibenden Betrag ihrer Prämien-Stücke, je Zeile kaufmännisch gerundet, und legen ihn genau auf diese Zeilen. Der Rabatt wird im Verhältnis der Zeilenbeträge auf die Zeilen verteilt (größter Rest). Gratis-Lieferung nimmt die verbleibende Liefergebühr. Keine Zeile fällt unter 0, der Lieferrabatt nie über die Gebühr, die Summe nie unter 0.
5. **MwSt.:** Der Rabatt einer Zeile wird auf die Sätze der Zeile verteilt (Produkt, Aufpreise, Menüanteile), im Verhältnis ihrer Beträge, ganze Cent nach größtem Rest. Ein Lieferrabatt mindert die Liefergebühr. Die MwSt.-Aufteilung ergibt immer genau die Summe (`cart_vat_breakdown`, `order_vat_breakdown`).

## Antwort des Preislaufs

Zusätzlich zu `docs/PREISBERECHNUNG.md`:

- je Zeile `discountCents`,
- `discounts`: `[{"promotionId", "source" (automatic | coupon), "label", "code", "type", "discountCents", "deliveryDiscountCents", "lines": [{"index", "discountCents"}]}]` in der Reihenfolge des Preislaufs,
- `discountCents` (Ware), `deliveryDiscountCents`,
- `notApplied`: `[{"promotionId", "source", "label", "code", "reason", "missingCents"}]`,
- `coupon`: `null` ohne Code, sonst `{"code", "applied", "reason", "missingCents", "label"}`,
- `rewards`: was der Kunde für eine Prämie dazunehmen oder wählen kann: jede Buy-X-Get-Y-Aktion mit `reward_missing` und jedes Gratisprodukt, dessen Regeln und Mindestbestellwert erfüllt sind: `[{"promotionId", "source", "label", "code", "type", "percent", "quantity" (Y), "missingQuantity" (noch fehlende Prämien-Stücke), "chosenProductId" (die Wahl des Kunden, wenn sie ein Prämienprodukt ist, sonst `null`), "applied", "products": [{"productId", "productName", "priceCents", "needsOptions"}]}]`. `products`: Prämienprodukte im Shop, nicht ausverkauft, mit Allergenangaben (oder Menü), günstigste zuerst, höchstens 20; `needsOptions`: ein Menü oder ein Produkt mit Pflichtoptionen ohne gültige Vorauswahl.

`totalCents = subtotalCents - discountCents + deliveryFeeCents - deliveryDiscountCents`.

## Bestellung

`create_public_order_secure_v2` nimmt den Code im Kontext: `p_context = {"couponCode": "SOMMER10"}`. Das Bestell-RPC

- sperrt vor dem Preislauf die begrenzten Aktionen, die die Bestellung nutzen könnte (Gesamtlimit, Limit je Kunde, Neukunden), in fester Reihenfolge, und einen Code mit `max_uses`. Zwei gleichzeitige Bestellungen um die letzte Nutzung laufen so nacheinander; die zweite sieht die Nutzung der ersten und bekommt sie nicht.
- rechnet mit den Kontaktdaten der Bestellung (E-Mail, Telefon, Konto),
- lehnt die Bestellung ab, wenn der Code nicht gilt (`22023`, Hinweis `coupon_<grund>`), außer der Code hat nur gegen eine bessere Aktion verloren (`not_combinable`): Dann gilt die bessere. `not_new_customer` und `usage_limit_customer` kommen beide als `coupon_not_available`: Sie vergleichen die mitgeschickte E-Mail und Telefonnummer mit anderen Bestellungen, und die Antwort soll nicht verraten, ob jemand mit diesen Daten schon bestellt oder den Code eingelöst hat. Das Angebot (`quote_cart_v1`) prüft frühere Bestellungen und Einlösungen nur über das eigene Kundenkonto und seine Anmelde-E-Mail, nie über E-Mail oder Telefonnummer im Kundenkonto, die der Kunde ohne Nachweis ändert. So hängt kein Angebot von den Bestellungen anderer ab und nennt den genauen Grund. Dafür kann das Angebot einen Rabatt zeigen, den die Bestellung dann mit `coupon_not_available` ablehnt (z. B. frühere Gastbestellung mit anderer Telefonnummer).
- lehnt die Bestellung mit `price_changed` ab, wenn sie mehr kosten würde als der Gesamtbetrag, den der Shop angezeigt hat (`expectedTotalCents` im Kontext, `docs/PREISBERECHNUNG.md`), z. B. weil eine automatische Neukunden-Aktion aus dem Angebot bei der Bestellung wegen der Telefonnummer nicht mehr gilt. Der Shop holt dann ein neues Angebot, und der Kunde bestätigt den neuen Gesamtbetrag.
- schreibt je Zeile `discount_cents`, je angewendeter Aktion eine Einlösung und `orders.discount_cents`,
- lehnt Online-Zahlung mit 0 € weiterhin ab (`zero_total_online_payment`).

Die Antwort nennt zusätzlich `discountCents` (Ware und Lieferung).

## Buy X Get Y und Gratisprodukt

Plan 4.6 und B5. Beide Typen laufen wie jede andere Aktion durch Prüfung, Kombination und Pipeline; nur was sie abziehen, ist anders.

**`buy_x_get_y`:** `buy_quantity` (X) Stück aus den Zielen `role = 'qualifier'` bringen `get_quantity` (Y) Stück aus den Zielen `role = 'reward'` (ohne Reward-Ziele: die Qualifier-Ziele) mit `reward_percent` (über 0 bis 100) Rabatt. `repeatable`: gilt je vollem Satz mehrfach, sonst einmal je Bestellung. Als Auslöser zählt der Server zuerst Stücke, die kein Prämien-Stück sind, dann die teuersten; Prämie sind die **günstigsten** übrigen Stücke. Treueprämien und Menüzeilen (je nach `bundle_rule`) zählen weder als Auslöser noch als Prämie.

| Beispiel (Plan 4.6) | buy | get | Qualifier | Reward | % | Test |
|---|---|---|---|---|---|---|
| 1 kaufen, 1 gratis | 1 | 1 | Kategorie Köfte | (gleich) | 100 | BX-02 |
| 2 kaufen, 1 gratis | 2 | 1 | Kategorie Köfte | (gleich) | 100 | BX-03 |
| 2 Köfte → Pommes gratis | 2 | 1 | Kategorie Köfte | Produkt Pommes | 100 | BX-04 |
| Pizza kaufen → Getränk 50 % | 1 | 1 | Kategorie Pizza | Kategorie Getränke | 50 | BX-05 |
| 3 Getränke → günstigstes gratis | 2 | 1 | Kategorie Getränke | (gleich) | 100 | BX-06 |

**`free_product`:** ab `min_order_cents` gibt es `get_quantity` Stück aus den Reward-Zielen (die Prämien-Auswahl) mit `reward_percent` Rabatt, z. B. „ab 25 € Getränk nach Wahl“ (BX-07). Der Kunde wählt das Produkt; der Shop schickt die Wahl im Kontext: `{"rewardChoices": {"<Aktions-ID>": "<Produkt-ID>"}}` (höchstens 20 Einträge). Ohne Wahl, oder wenn das gewählte Produkt nicht im Warenkorb liegt oder kein Prämienprodukt ist, ist das **günstigste** Prämien-Stück im Warenkorb gratis. `chosenProductId` in `rewards` nennt die Wahl nur, wenn das gewählte Produkt als Prämien-Stück im Warenkorb liegt. Eine Wahl für eine unbekannte Aktion wird übergangen. Ein Gratisprodukt ist nie `repeatable` und hat kein `buy_quantity`.

**Das Prämien-Stück liegt im Warenkorb.** Der Rabatt landet als `discount_cents` auf den Zeilen, die es tragen. Fehlt es, gilt die Aktion nicht (`reward_missing`), und `rewards` nennt, was der Kunde dazunehmen kann („Pommes gratis dazunehmen?“). Ein Coupon mit `reward_missing` sperrt die Bestellung wie jeder andere Grund (`coupon_reward_missing`). **Jedes Angebot gilt für sich** (Entscheidung des Inhabers, 24.10.): Ein Buy-X-Get-Y- oder Gratisprodukt-Angebot hat feste Werte und gilt, sobald seine eigene Bedingung erfüllt ist, auch neben anderen solchen Angeboten und auch wenn es nicht kombinierbar ist („Pide → Cola gratis“ und „2 Köfte → Pommes gratis“ in einer Bestellung, BX-14). Gegen Prozent-, Betrags- und Liefer-Rabatte gilt die Kombination wie oben. Ein Stück im Warenkorb zählt dabei für höchstens ein Angebot, als Auslöser oder als Prämie, nie für beides, und eine Prämie ist nur einmal gratis. Die Stücke werden Stück für Stück verteilt, nicht zeilenweise (`promotion_hand_out`): zuerst das Angebot mit dem größeren Rabatt (höheres `reward_percent`, dann mehr Cent auf den Stücken, die es allein nähme), dann in der Reihenfolge der Pipeline; bei Gleichstand zuerst der Coupon, dann in der Reihenfolge der Pipeline; jedes nimmt seine Auslöser und Prämien wie allein, aber nur aus den Stücken, die noch frei sind. `rewards` zeigt ein Angebot der gewinnenden Wahl so, wie die Verteilung es ließ: Hat ein Buy-X-Get-Y-Angebot sein Prämien-Stück an ein anderes Angebot verloren, fragt der Shop nach einem weiteren („Cola gratis dazunehmen?“); ein Gratisprodukt nennt, wie viele Stücke ihm noch fehlen. Ein Angebot außerhalb der gewinnenden Wahl, dessen Bedingung erfüllt ist (`missingQuantity` 0, nicht angewandt), zeigt der Shop nicht an. Das Ergebnis hängt so weder davon ab, ob gleiche Stücke in einer Zeile oder in mehreren liegen, noch von den Aktions-IDs (BX-13, BX-14). Die übrigen kombinierbaren Aktionen und der Coupon wirken unverändert in der Reihenfolge der Pipeline.

**Offene Entscheidungen des Inhabers bleiben wie in B2:** Der Mindestbestellwert zählt die Ware vor Rabatten, ein Prämien-Stück im Warenkorb also mit (25,50 € mit dem Gratis-Getränk erreichen „ab 25 €“). Kombination über `is_combinable` je Aktion wie oben (Buy X Get Y und Gratisprodukt untereinander: jedes Angebot für sich). Nutzungen zählen wie oben.

**Im Shop:** An der Kasse steht unter den Rabattzeilen je Eintrag von `rewards` ein Kasten mit der Bezeichnung, einer Frage („Pommes gratis dazunehmen?“, „Gratis dazu – wähle aus:“) und den Produkten mit Preis (`RewardOffers.tsx`). Beim Gratisprodukt wählt ein Tipp das Produkt (`rewardChoices`, mit Angebot und Bestellung geschickt; der Shop hält die Wahl, sie bleibt also über das Produktfenster erhalten) und legt es in den Warenkorb, falls es noch fehlt. Bei Buy X Get Y legt ein Tipp immer ein weiteres Stück in den Warenkorb, auch wenn das Produkt schon darin liegt. Ein Prämienprodukt kommt ohne Optionen in den Warenkorb, wie aus dem unberührten Produktfenster (nichts ist vorausgewählt, `docs/OPTION_RULES.md`). Braucht das Produkt Optionen oder ist es ein Menü, öffnet sich das Produktfenster. Die Kasse im Kundenkonto kann nichts hinzufügen: Sie bietet beim Gratisprodukt nur Produkte an, die schon im Warenkorb liegen, und bei Buy X Get Y keines. Was die Prämie abzieht, zeigt das nächste Angebot als Rabattzeile. Liegt das Prämien-Stück im Warenkorb, gilt die Prämie aber nicht (eine andere Aktion gewinnt), zeigt die Kasse für sie keinen Kasten.

## Raten von Codes

Unbekannte Codes zählen je Anschluss (`coupon_attempt`, `docs/MISSBRAUCHSSCHUTZ.md`): **20 in 10 Minuten, 100 in 24 Stunden**. Danach bekommt der Anschluss für jedes Angebot und jede Bestellung **mit** Code HTTP 429 (`rate_limited`), auch für einen gültigen Code. Angebote ohne Code, gültige Codes und andere Anschlüsse zählen nicht. Eine Bestellung mit unbekanntem Code zählt ebenfalls und wird mit HTTP 400 (`coupon_unknown`) beantwortet. Abgewiesene Versuche stehen in `rate_limit_denials`.

## Im Shop

Im Warenkorb und an der Kasse steht unter den Positionen ein Feld „Gutscheincode“ mit „EINLÖSEN“. Beide teilen sich denselben Code: Im Warenkorb eingelöst, steht er auch an der Kasse (und umgekehrt); nach der Bestellung ist er weg. Der Shop schickt den Code mit dem Angebot und der Bestellung und zeigt nur, was der Server sagt:

- jede angewendete Aktion als eigene Zeile („Gutschein DREI · 3 € Gutschein −3,00 €“), Gesamt und MwSt. aus dem Angebot,
- unter dem Feld, ob der Code gilt, oder den Grund auf Deutsch (z. B. „Für diesen Gutschein fehlen noch 2,50 € Bestellwert.“),
- ein Code, der nicht gilt, sperrt das Bestellen, bis er entfernt wird (außer `not_combinable`),
- lehnt das Bestell-RPC den Code ab (z. B. weil inzwischen aufgebraucht), steht der Grund auf Deutsch an der Kasse,
- braucht der Code ein Kundenkonto (`needs_account`) und der Kunde ist Gast, steht „Bitte melde dich an, um diesen Code zu nutzen.“ darunter, mit „EINLOGGEN ODER REGISTRIEREN“: an der Kasse öffnet das das Einloggen bzw. Konto-Erstellen der Kasse, im Warenkorb geht es zur Kasse mit offenem Einloggen. Der Code bleibt stehen, auch nach dem Login mit Google oder Apple (der Shop hält ihn im Tab, `koefteman.ordering.coupon.v1` in sessionStorage, bis der Code entfernt, bestellt oder der Warenkorb leer ist); sobald das Kundenkonto da ist, fragt der Shop das Angebot neu, und der Code gilt mit dem Limit je Kunde,
- die Bestätigung zeigt den Rabatt der Bestellung.

Nach der Bestellung steht jede angewendete Aktion oder jeder Coupon als eigene Zeile über dem Gesamtbetrag (Bezeichnung bzw. „Gutschein CODE · Bezeichnung“, minus Betrag), gelesen aus den gespeicherten Einlösungen (`promotion_redemptions`, `order_discounts`): im Admin in der Bestelldetailansicht, in der Bestell-E-Mail unter den Positionen (`{{order_items}}`) und im Kundenkonto unter „Meine Bestellungen“. E-Mail und Kundenkonto zeigen davor die Liefergebühr, damit Positionen, Gebühr und Rabatte den Gesamtbetrag ergeben. Die Warnung an das Restaurant bei verspätet bestätigter Zahlung nennt die angewendeten Rabatte; eine Zahlung, die nach dem Fehlschlag doch eingeht, kann ein Limit in seltenen Fällen überschreiten, das Personal entscheidet dann über Zubereiten oder Erstatten.

Automatische Aktionen erscheinen ohne Zutun als Rabattzeilen, im Warenkorb wie an der Kasse. Der Warenkorb fragt das Angebot für Abholung; ein Code, der nur bei Lieferung gilt, sagt dort „Dieser Gutschein gilt nur bei Lieferung; die Bestellart wählst du an der Kasse.“ und sperrt nichts. Erst die Kasse entscheidet mit Bestellart und Postleitzahl.

## Angebote im Shop (B4)

`get_storefront_promotions_v1(p_tenant_id)` (Gäste und Kunden, nur lesen) liefert die laufenden automatischen Aktionen eines aktiven Restaurants: aktiv, im Zeitfenster und mit nicht aufgebrauchtem Gesamtlimit (gezählt wie im Preislauf). Coupons erscheinen nie, denn ein Code bleibt geheim, bis jemand ihn eingibt. Ebenso wenig erscheinen der interne Name, Codes, Limits oder Einlösungen. Je Aktion: `id`, `label` (= `public_label`), `type`, `percent`, `amountCents`, `minOrderCents`, `startsAt`, `endsAt`, `orderTypes`, `newCustomersOnly`, `bundleRule`, `includes` / `excludes` (Kategorien und Produkte mit Namen; bei Buy X Get Y: was der Kunde kauft), dazu für Buy X Get Y und Gratisprodukt `buyQuantity`, `getQuantity`, `rewardPercent`, `repeatable` und `rewards` (was gratis dazukommt; leer: dasselbe wie `includes`). Sortiert nach der Priorität (höchste zuerst), dann nach dem nächsten Ende, dann nach der ältesten Aktion. Dazu `now`, die Zeit des Servers, damit der Countdown nicht von der Uhr des Geräts abhängt.

Der Shop zeigt die Regeln so, wie das Restaurant sie eingestellt hat. Er rechnet nichts aus:

- **Pillen oben auf der Startseite** (im Startblock direkt unter der Sektion „Menüs“, ohne Menüs ganz oben; unter dem Hinweis, dass gerade keine Bestellungen möglich sind, und unter der Infozeile mit Öffnungszeit, Abhol-/Lieferzeit und Adresse, `docs/DESIGN_SYSTEM.md` „Shop v2“; umbrechend, keine Wisch-Reihe): je Angebot Wert fett („−10 %“, „−3,00 €“, „Gratis-Lieferung“, „1 + 1 gratis“, „Gratis dazu“) und Bezeichnung, die erste rot. Hat das Restaurant eine Stempelkarte, kommt eine Pille „10 = 1 Köfte-Karte“ dazu (führt zu den Teilnahmebedingungen). Ohne laufendes Angebot und ohne Stempelkarte erscheinen keine Pillen.
- **Seite „Angebote“** (`#angebote`, über eine Angebots-Pille): alle Angebote mit ihren Bedingungen als Liste („Auf Getränke“, „Außer Ayran“, „Beim Kauf von 1× Pide“, „1× Cola gratis, das günstigste Stück“, „1× Getränke nach Wahl gratis“, „Nur auf Menüs“, „Nur bei Lieferung“, „Für Neukunden mit Kundenkonto“) und dem Ende („Gültig bis …“), dazu der Hinweis, dass Angebote automatisch gelten und Gutscheincodes im Warenkorb oder an der Kasse eingelöst werden.
- **Countdown** auf der Seite „Angebote“ bei Angeboten mit Ende: „Endet in 3 Tagen“, „Endet in 1 Tag“, dann sekundengenau „Noch 05:12:09“. Ein Angebot, das abläuft, verschwindet ohne Neuladen.
- **„Noch 3,50 € bis …“** im Warenkorb und an der Kasse: die kleinste Lücke, die das Angebot (`quote_cart_v1`) für eine automatische Aktion in `notApplied` nennt (`reason = min_order`, `missingCents`), mit deren Bezeichnung. Der Betrag stammt also vom Preislauf. Der Mindestbestellwert zählt wie dort den Warenwert vor Rabatten. Eine Aktion, die aus einem anderen Grund nicht gilt (z. B. nur für Neukunden), erscheint hier nicht. Eine Gratis-Lieferung wird nicht genannt, solange das Angebot keine Liefergebühr hat (Abholung oder ein Liefergebiet ohne Gebühr); ihren Typ kennt der Shop aus den Angeboten (`get_storefront_promotions_v1`, über `promotionId`).

Was ein Warenkorb tatsächlich bekommt, zeigen allein die Rabattzeilen des Angebots. Die Bedingungen der Karte (z. B. Kombination mit anderen Aktionen) entscheidet der Preislauf.

## Admin (Marketing → Aktionen & Coupons)

Inhaber und Admins legen Aktionen und Coupons an, ändern sie, schalten sie ein und aus und löschen unbenutzte. Personal, Küche und Fahrer sehen die Seite nicht (wie Marketing → Upselling). Die Seite zeigt:

- oben: wie viele Aktionen gerade laufen, Einlösungen und Rabatt gesamt (gezählt wie die Limits: Bestellung weder storniert noch erstattet, Zahlung nicht fehlgeschlagen),
- **Aktionen** (ohne Code) und **Coupons** (mit Codes), je Zeile Wert, Bezeichnung im Shop, Status (Läuft, Aus, Geplant, Abgelaufen, Aufgebraucht, Kein aktiver Code), Regeln, Codes und Einlösungen, mit Schalter, Bearbeiten und Löschen (nur ohne Einlösung),
- **Einlösungen**: welche Bestellung welchen Rabatt bekommen hat, neueste zuerst, filterbar nach Aktion, mit Bestellnummer, Bezeichnung und Code wie zum Bestellzeitpunkt, Betrag und ob die Nutzung noch zählt. Ein Klick öffnet die Bestellung. Keine Kundendaten.

Umsatz, Rabatt und Einlösungen je Aktion und je Code für einen Zeitraum zeigt Marketing → Statistiken (`docs/MARKETING_STATISTIKEN.md`).

Im Formular stehen alle Felder der Tabelle `promotions`: interner Name, Bezeichnung im Shop, Rabatt (Prozent, fester Betrag, Gratis-Lieferung), Mindestbestellwert, Beginn und Ende (Zeit des Geräts), Abholung und Lieferung, „Nur für“ und „Ausgenommen“ (Produkte, Menüs, Kategorien), Menüs (ausgenommen, eingeschlossen, nur Menüs), Neukunden (optional mit Konto-Alter), Limit insgesamt und je Kunde, bei Coupons „Nur mit Kundenkonto“, kombinierbar, aktiv, bei Aktionen die Priorität (0 bis 100). Die Liste nennt „nur mit Kundenkonto“ in den Regeln. Die Liste nennt eine Priorität über 0 in den Regeln („Priorität 20“). Unter den Einlösungen steht der Bereich „Guthaben“ (nur lesen, `docs/GUTHABEN_PUNKTE.md`). Ein neuer Coupon bekommt beim Speichern seinen ersten Code; weitere Codes, ihr Limit (`max_uses`, z. B. 1 für Einmal-Codes) und ihr Schalter stehen im geöffneten Coupon. Rabatt „Kaufe X – bekomme Y gratis“: was der Kunde kauft (ein Produkt, Menü oder eine Kategorie) und was gratis dazukommt (gleiches Produkt, ein anderes Produkt oder eine Kategorie); neu angelegt gilt 1 + 1 gratis, ein gespeichertes Angebot behält Menge, Prozent, `repeatable` und Ausnahmen. Ein Gratisprodukt nach Wahl steht in der Liste und lässt sich schalten, ändern nur über die API (Service-Role-Beispiel unten).

Codes, die das Empfehlungsprogramm als Belohnung vergeben hat (`docs/EMPFEHLUNGEN.md`), stehen nicht in der Code-Liste, lassen sich hier weder ändern noch löschen und zählen nicht gegen die 1000 Codes; eine Aktion, die als Belohnung eingestellt ist oder Belohnungen hat, ist nicht löschbar (`deletable` falsch, `promotion in use`).

Die Regeln des Preislaufs ändert die Seite nicht: Mindestbestellwert vor Rabatten, Kombination je Aktion über „kombinierbar“, Rückgabe der Nutzung bei Storno, Erstattung oder fehlgeschlagener Zahlung, Neukunden nur mit Kundenkonto, alles wie oben.

| Funktion | Was |
|---|---|
| `get_promotions_v1(tenant)` | `canEdit` und alle Aktionen, neueste zuerst: die Felder (`name`, `publicLabel`, `trigger`, `type`, `percent`, `amountCents`, `minOrderCents`, `startsAt`, `endsAt`, `orderTypes`, `audience`, `newCustomerDays`, `bundleRule`, `isCombinable`, `usageLimitTotal`, `usageLimitPerCustomer`, `isActive`, `buyQuantity`, `getQuantity`, `rewardPercent`, `repeatable`, `priority`, `requiresAccount`, `targets: [{productId, categoryId, exclude, role}]`) mit `id`, `createdAt`, `updatedAt`, `uses`, `discountCents`, `deletable` und `codes: [{id, code, maxUses, isActive, uses, deletable, createdAt}]`. `deletable` ist wahr, solange keine Bestellung (auch keine stornierte) die Aktion oder den Code eingelöst hat; nur dann lässt sich löschen (und ein Code umbenennen). |
| `save_promotion_v1(tenant, promotion, source)` | Legt an (`id` null) oder ändert, mit denselben Feldern (`priority` optional: ganze Zahl 0 bis 100, fehlt sie, bleibt die bisherige, bei einer neuen Aktion 0; `requiresAccount` optional: true oder false, fehlt es oder ist null, bleibt die bisherige Einstellung, bei einem neuen Coupon aus; true bei einer automatischen Aktion ist `invalid promotion`, wird ein Coupon zur automatischen Aktion, ist es aus); die Filter werden als Ganzes ersetzt (höchstens 100). Zusätzlich zu den Regeln der Tabelle: Buy X Get Y braucht `buyQuantity` und `getQuantity` (1 bis 99) und `rewardPercent` (über 0 bis 100), ein Gratisprodukt `getQuantity` und `rewardPercent`, kein `buyQuantity` und nie `repeatable`, alle anderen Typen keines davon; `role` ist `qualifier` (ohne Angabe) oder `reward`, Prämien-Ziele nur für diese beiden Typen, jedes Ziel höchstens einmal je Rolle, so behält ein wieder gespeichertes Angebot seine Prämien-Ziele; Gratis-Lieferung braucht Lieferung und hat keine Filter; ein Coupon mit Codes bleibt ein Coupon. Höchstens 200 Aktionen je Restaurant. Ablehnungen: `invalid promotion`, `unknown product`, `unknown category`, `promotion has codes` (`22023`), `too many promotions` (`23514`), `promotion not found` (`P0002`), Rolle `42501`. Antwort wie `get_promotions_v1` plus `savedId`. |
| `set_promotion_active_v1(tenant, promotion, active, source)` | Schaltet eine Aktion (ein Coupon mit allen Codes) ein oder aus. |
| `delete_promotion_v1(tenant, promotion, source)` | Löscht eine unbenutzte Aktion mit Filtern und Codes; eine benutzte bleibt (`promotion in use`, `23503`). |
| `save_coupon_code_v1(tenant, code, source)` | `{"id", "promotionId", "code", "maxUses", "isActive"}`. Der Code wird in Großbuchstaben ohne Leerzeichen gespeichert, ein eingelöster behält seinen Text. Höchstens 1000 Codes je Restaurant. Ablehnungen: `invalid coupon code`, `not a coupon promotion` (`22023`), `coupon code taken` (`23505`), `coupon code in use` (`23503`), `too many coupon codes` (`23514`), `promotion not found`, `coupon code not found` (`P0002`). |
| `delete_coupon_code_v1(tenant, code, source)` | Löscht einen unbenutzten Code; ein benutzter bleibt (`coupon code in use`). |
| `list_promotion_redemptions_v1(tenant, promotion, limit, offset)` | Die Einlösungen, neueste zuerst (`limit` 1 bis 200): `id`, `createdAt`, `promotionId`, `label`, `code`, `source`, `type`, `discountCents`, `deliveryDiscountCents`, `orderId`, `orderNumber`, `orderType`, `orderStatus`, `paymentStatus`, `orderTotalCents`, `counts`, dazu `hasMore`. |

`source` ist `admin_ui`, `api` oder `ai`; Admin, API-Client und KI nutzen dieselben Aufrufe. Jede Änderung steht im Audit-Protokoll (`tenant_admin_audit_events`: `promotion.created`, `promotion.updated`, `promotion.deleted`, `coupon_code.created`, `coupon_code.updated`, `coupon_code.deleted`, vorher und nachher); ein Speichern ohne Änderung schreibt nichts. Ein inaktives Restaurant liest, ändert aber nichts. Die Tabellen bleiben für Mitglieder nur lesbar; die RPCs prüfen Rolle und Restaurant und finden nie die Aktionen, Codes, Produkte oder Kategorien eines anderen Restaurants.

Usta (Stufe 4, `docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md`) ändert Aktionen und Coupons nur über Karten, die der Mensch bestätigt: `usta_save_promotion_v1`, `usta_set_promotion_active_v1` und `usta_delete_promotion_v1` (nur Inhaber) prüfen den Usta-Bereich und das gezeigte „Vorher“ und rufen dann diese RPCs mit `source` `ai` auf. Angebote des Empfehlungsprogramms ändert Usta nie.

Buy X Get Y mit anderen Mengen oder Prozenten und das Gratisprodukt legt der Betreiber bis auf Weiteres mit der Service-Role an:

```sql
-- 2 Köfte → Pommes gratis (Qualifier: Kategorie Köfte, Prämie: Produkt Pommes):
insert into public.promotions(tenant_id, name, public_label, trigger, type, buy_quantity, get_quantity, reward_percent)
values ('<tenant-id>', 'Köfte + Pommes', '2 Köfte → Pommes gratis', 'automatic', 'buy_x_get_y', 2, 1, 100);
insert into public.promotion_targets(tenant_id, promotion_id, category_id, role) values ('<tenant-id>', '<promotion-id>', '<köfte-kategorie>', 'qualifier');
insert into public.promotion_targets(tenant_id, promotion_id, product_id, role) values ('<tenant-id>', '<promotion-id>', '<pommes-id>', 'reward');

-- Ab 25 € Getränk nach Wahl:
insert into public.promotions(tenant_id, name, public_label, trigger, type, min_order_cents, get_quantity, reward_percent)
values ('<tenant-id>', 'Getränk gratis', 'ab 25 € Getränk nach Wahl', 'automatic', 'free_product', 2500, 1, 100);
insert into public.promotion_targets(tenant_id, promotion_id, category_id, role) values ('<tenant-id>', '<promotion-id>', '<getränke-kategorie>', 'reward');
```

## Tests

`supabase/tests/promotions/run.sh` (Container ohne Netz, synthetische Daten):

- PR-01 / PR-02: RLS, Rechte, Einschränkungen, keine Verknüpfung über Restaurantgrenzen,
- PR-03 / PR-04: Typen, Rundung, alle Regeln, Filter mit Unterkategorien und Ausschlüssen, Menüzeilen, Treueprämien,
- PR-05: Kombinationsmatrix (Regeln oben), keine Zeile unter 0, 0 € nur bar,
- PR-06: MwSt.-Kontrollsumme über 400 erzeugte Warenkörbe (Typen, Filter, Menüs, Optionen, Lieferung, Code),
- PR-07: Die Bestellung speichert, was das Angebot zeigte; spätere Änderungen ändern nichts,
- PR-08 / PR-09: Limits gesamt, je Code, je Kunde (Konto, E-Mail, Telefon in jeder Schreibweise), Neukunden,
- PR-10: Mandantentrennung, PR-11: Raten von Codes, PR-12: wer was liest und schreibt,
- PR-15: „Nur mit Kundenkonto“: Gast bekommt `needs_account` im Angebot und `coupon_needs_account` bei der Bestellung, auch mit anderer E-Mail und Telefonnummer; eingeloggt gilt der Code einmal je Konto; ausgeschaltet löst ihn ein Gast wie bisher ein; eine automatische Aktion kann es nicht haben,
- PR-13 (`03_concurrency.sh`): zwei gleichzeitige Bestellungen um die letzte Nutzung (Gesamtlimit, `max_uses`, je Kunde, automatisch) in zwei echten Sitzungen; die zweite wartet und bekommt die Nutzung nicht.

`supabase/tests/promotions_bxgy/run.sh` (gleiche Stammdaten, dazu Köfte, Pommes, Pizza, Wasser, Saft mit Pflichtoption):

- BX-01: Werte je Typ, Rollen, Rechte der neuen Funktionen,
- BX-02 bis BX-06: die fünf Beispiele aus Plan 4.6 (Tabelle oben) mit `reward_missing`, `needs_more_items` und `repeatable`,
- BX-07 / BX-08: „ab 25 € Getränk nach Wahl“: Angebot der Getränke, günstigstes ohne Wahl, Wahl des Kunden, Wahl außerhalb des Warenkorbs, Mindestbestellwert; die Bestellung speichert Zeilenrabatt und Einlösung,
- BX-09: Treueprämien und Menüzeilen (`bundle_rule`), BX-10: Kombination und Coupon mit `reward_missing`, BX-11: `rewardChoices` im Kontext,
- BX-12: 400 erzeugte Warenkörbe mit allen Beispielen zusammen: keine Zeile unter 0, MwSt. = Gesamt, Bestellung = Angebot; die 50-%-Prämie dazu macht den Gesamtbetrag nie höher,
- BX-13: zwei kombinierbare Prämien-Aktionen auf denselben Getränken: ein Stück ist Prämie höchstens einer Aktion, der größere Rabatt bekommt zuerst, in einer Zeile oder in zweien; 10 % und Coupon bleiben in der Kombination,
- BX-14: jedes Angebot gilt für sich (Pide → Cola und 2 Köfte → Pommes in einer Bestellung); 3 Cola in einer Zeile oder in dreien geben dasselbe; Gratis-Getränk und „3 Getränke → günstigstes gratis“ geben dasselbe, egal welche IDs und welche Reihenfolge,
- BX-14 (Fortsetzung): Gratis-Getränk und „Pide → Cola gratis“ auf einer Cola in beiden Reihenfolgen (eines gilt, das andere fragt nach einem weiteren Stück), Coupon PIDECOLA gewinnt den Gleichstand und wird bestellt, bei 2 Pizzen gilt „1 + 1“ allein.

`supabase/tests/promotion_admin/run.sh` (gleiche Fixtures): PA-01 Rechte der RPCs, PA-02 nur Inhaber und Admins, PA-03 Anlegen mit allen Feldern und Filtern, Audit, Preislauf, PA-04 ungültige Eingaben, PA-05 Ändern und Schalten, PA-06 Codes, PA-07 Einlösungen, Zählen und Löschen nur ohne Nutzung, PA-08 Limits und inaktives Restaurant, PA-09 Buy X Get Y und Gratisprodukt mit Werten und Rollen (speichern, zurückgeben, Audit, Preislauf, wieder speichern ohne Verlust der Prämien-Ziele, ungültige Werte), PA-10 „Nur mit Kundenkonto“ (aus bei neuem Coupon, speichern, zurückgeben, Audit, fehlt es: bleibt, nicht bei automatischen Aktionen).

`supabase/tests/storefront_promotions/run.sh` (gleiche Fixtures): SP-01 Rechte, SP-02 welche Aktionen erscheinen (nur laufende automatische des Restaurants, Reihenfolge, nichts bei inaktivem Restaurant), SP-03 was eine Karte enthält (nie interner Name, Codes, Limits), SP-04 aufgebrauchtes Gesamtlimit, SP-05 die Lücke zum Mindestbestellwert im Angebot, SP-06 Aufruf als Gast und als Kunde, SP-07 Buy X Get Y und Gratisprodukt mit Mengen, Prozent, `includes` und `rewards`.

`supabase/tests/extended_rewards/run.sh` (gleiche Fixtures): ER-10 Prioritäten im Preislauf (Gleichstand, größerer Rabatt gewinnt, Reihenfolge beim Kombinieren), ER-11 Priorität in `save_promotion_v1`, Audit und Reihenfolge im Shop.

Der Golden-Test `supabase/tests/price_cart/run.sh` bestätigt, dass Warenkörbe ohne Aktion genau wie vorher bepreist werden und ältere Bestellungen ihre Kontaktschlüssel bekommen.
