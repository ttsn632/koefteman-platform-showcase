# Marketing-Statistiken

Stand: 25.10.2026 (Plan Phase E, E2). Migrationen: `supabase/migrations/202610241601_marketing_stats.sql`, Empfehlungs-Trichter `supabase/migrations/202610251001_marketing_stats_referrals.sql`; Werbe-Block `supabase/migrations/202610291301_order_ad_events.sql`, Google Ads `supabase/migrations/202610292141_google_ads_consent_mode.sql`, Google Analytics `supabase/migrations/202611032201_google_analytics_consent.sql` (`docs/WERBE_TRACKING.md`); Treueprogramm `supabase/migrations/202610300701_loyalty_cost_report.sql` (`docs/TREUEPROGRAMM.md`, „Treuekosten“). Admin: Marketing → Statistiken (`apps/admin/src/MarketingStats.tsx`, `apps/admin/src/marketingStatsModel.ts`). Tests: `supabase/tests/marketing_stats/run.sh`, `node --test apps/admin/tests/marketing-stats.test.mjs`.

Die Seite zeigt für einen Zeitraum, was Aktionen, Coupons, Empfehlungen und Upselling gebracht haben, mit Stempelkarten den Block Treueprogramm (`docs/TREUEPROGRAMM.md`) und bei aktivem Werbe-Kanal oder Zahlen im Zeitraum zusätzlich den Block Werbe-Tracking (`docs/WERBE_TRACKING.md`). Sie ändert nichts. Die Marketing-Zahlen kommen aus `get_marketing_stats_v1` (keine eigene Tabelle); der Werbe-Block aus `get_tracking_consent_stats_v1`. Inhaber und Admins sehen die Seite, Personal, Küche und Fahrer nicht (wie die anderen Marketing-Seiten).

## Zeitraum

Heute, 7 Tage, 30 Tage (Standard), dieser Monat, letzter Monat oder ein eigener Zeitraum mit Von und Bis. Gezählt werden ganze Kalendertage in der Zeitzone des Betriebs (`tenants.timezone`, sonst Europe/Berlin), beide Tage eingeschlossen, höchstens 366 Tage auf einmal.

## Was gezählt wird

Eine Bestellung zählt, wenn sie im Zeitraum angelegt wurde, nicht storniert ist und ihre Zahlung weder erstattet noch fehlgeschlagen ist. Das ist dieselbe Regel wie für die Einlösungen und Limits unter Aktionen & Coupons (`docs/AKTIONEN_COUPONS.md`); eine noch offene Online-Zahlung zählt also mit. Die Zahlen je Aktion sind damit die Einlösungen der Seite Aktionen & Coupons, auf den Zeitraum beschränkt.

| Zahl | Bedeutung |
|---|---|
| Umsatz | Summe der Bestellbeträge nach allen Rabatten (`orders.total_cents`) der gezählten Bestellungen, mit Anzahl. |
| Mit Rabatt | Gezählte Bestellungen mit mindestens einer Einlösung, ihr Anteil und ihr Umsatz. |
| Rabatt gesamt | Summe aller gewährten Rabatte (Waren und Lieferung), Einlösungen und davon mit Code (`couponUses`: nur gewöhnliche Gutscheincodes, nicht persönliche Empfehlungs-Belohnungen; entspricht der Summe der Zeilen unter Je Gutscheincode). |
| Je Aktion / Coupon | Einlösungen, Umsatz der Bestellungen (nach Rabatt) mit Durchschnitt, Rabatt (davon Lieferung). Eine Bestellung mit zwei Rabatten zählt bei beiden; die Summen oben zählen sie einmal. Eine inzwischen ausgeschaltete Aktion behält ihre Zahlen. Einlösung einer persönlichen Empfehlungs-Belohnung erscheint mit Trigger `referral` (Label „Empfehlung“), nicht als gewöhnlicher Coupon. |
| Kaufe X – bekomme Y | Die Aktionen und Coupons der Rabattarten „Kaufe X – bekomme Y gratis“ und „Gratisprodukt nach Wahl“ (`docs/AKTIONEN_COUPONS.md`, B5) mit denselben Zahlen; der Rabatt ist der Wert der verschenkten oder vergünstigten Stücke. Sie stehen auch in der Liste je Aktion und in den Summen. |
| Je Gutscheincode | Einlösungen, Umsatz und Rabatt je Code, mit seiner Aktion. Persönliche Empfehlungs-Belohnungscodes (`coupon_codes.is_referral_reward`) stehen hier nicht; sie zählen unter Empfehlungen. |
| Empfehlungen | Trichter des Programms (`docs/EMPFEHLUNGEN.md`) im Zeitraum: eingeladen (`claimed_at`), davon noch wartend (`pending`), qualifiziert (`qualified_at`), belohnt (qualifiziert und Status `rewarded`), zur Prüfung (Belohnungen `held` mit `created_at`), eingelöste Belohnungen (zählende Einlösungen persönlicher Codes), abgelehnte Claims (`referral_claim_refusals`), widerrufene Belohnungen (`revoked_at`), Storno und Betrug (`decided_at`). Keine Namen oder Kontaktdaten. Lifetime-Kacheln bleiben unter Marketing → Empfehlungen. |
| Upselling | Vorschläge, die der Shop im Zeitraum gezeigt hat, davon angenommen (mit Quote) und deren Mehrumsatz, gesamt und je Regel. Gleiche Zahlen wie unter Marketing → Upselling (`docs/UPSELLING.md`), nur auf den Zeitraum beschränkt (Tag der Anzeige). |
| Treueprogramm | Eigener Block, sobald der Betrieb eine Stempelkarte hat oder im Zeitraum Prämien eingelöst wurden (`docs/TREUEPROGRAMM.md`, „Treuekosten“): Ist-Kosten der eingelösten Prämien (Kosten-Schnappschuss bei der Einlösung) gegen den Plan, Treue-Erlös (verkaufte Stück × heutiger Treueanteil), Deckung als Ampel mit Hinweis auf Preise oder Schwellen, offene Ansprüche (heute) und die Einlösequote der letzten 12 Monate, je Karte die Kosten. Eigene Funktion `get_loyalty_cost_stats_v1`; lädt sie nicht, fehlt nur dieser Block. |
| Werbe-Tracking | Eigener Block, sobald ein Werbe-Kanal an ist oder der Zeitraum Zahlen hat (`docs/WERBE_TRACKING.md`): Entscheidungen im Einwilligungsbanner (erlaubt, abgelehnt, geändert, widerrufen), Anteil der Besucher mit erlaubter Werbung (Meta, TikTok oder Google Ads; Google Analytics zählt nur in der Zahl je Anbieter, letzte Entscheidung im Zeitraum) und je Kanal die Server-Kaufereignisse (gesendet, Test, wartet, nicht gesendet, abgelehnt; Meta/TikTok). Eigene Funktion `get_tracking_consent_stats_v1`; lädt sie nicht, fehlt nur dieser Block. |

Keine Kundendaten: weder Namen noch E-Mail-Adressen oder Telefonnummern.

Die Seite ist in Abschnitte gegliedert (`SECTIONS` in `MarketingStats.tsx`). Eine neue Rabattart in `promotions` erscheint ohne Änderung je Aktion. Partner-Umsätze entfallen (Affiliate-Programm gestrichen).

## Schnittstelle

| Funktion | Wer | Was |
|---|---|---|
| `get_marketing_stats_v1(tenant, from, to)` | Inhaber, Admins (Admin, API, KI) | `range: {from, to, timeZone}`, `totals: {orders, revenueCents, discountedOrders, discountedRevenueCents, uses, couponUses (source=coupon und nicht is_referral_reward; ≡ Summe der coupons-Zeilen), discountCents, deliveryDiscountCents}`, `promotions: [{promotionId, name, publicLabel, trigger, type, isActive, uses, revenueCents, discountCents, deliveryDiscountCents}]` (`trigger` ist `automatic`, `coupon` oder `referral` für persönliche Belohnungscodes; meiste Einlösungen zuerst), `coupons: [{codeId, code, promotionId, promotionName, uses, revenueCents, discountCents}]` (ohne Empfehlungs-Belohnungscodes), `referrals: {claimed, pending, qualified, rewarded, held, rewardsRedeemed, refused, revoked, cancelled, fraud}`, `upselling: {shown, accepted, extraCents, rules: [{ruleId, name, step, isActive, shown, accepted, extraCents}]}`. Ablehnungen: `invalid range` (`22023`: Datum fehlt, Anfang nach Ende, mehr als 366 Tage), Rolle `42501`. |
| `get_loyalty_cost_stats_v1(tenant, from, to)` | Inhaber, Admins (Admin, API, KI) | `range`, `active`, `redeemed`, `costCents`, `withoutCost`, `cards: [{cardId, name, isActive, redeemed, costCents}]`, `plannedCostCents`, `plannedRedemptionRate`, `openClaims: {rewards, fractions, costCents, withoutCost}`, `redemptionRate: {redeemed, open, rate}`, `loyaltyRevenueCents`, `coverage: {ratio, light}` (`green`, `yellow`, `red`, `none`). Ablehnungen wie oben. |
| `get_tracking_consent_stats_v1(tenant, from, to, source)` | Inhaber, Admins (Admin, API, KI) | Werbe-Tracking-Block, Schnittstelle in `docs/WERBE_TRACKING.md` (Für API und KI). |

Jede Funktion prüft Rolle und Betrieb selbst (`security definer`) und liest nur Zeilen des Betriebs. Anonym sind sie nicht aufrufbar. Für den Zeitraum des Upsellings gibt es den Index `upsell_impressions_tenant_shown_idx`; für den Empfehlungs-Trichter `referrals_tenant_claimed_idx`, `referrals_tenant_qualified_idx` und `referral_reward_grants_tenant_created_idx`.

## Tests

`supabase/tests/marketing_stats/run.sh` (Container ohne Netz, synthetische Daten, Fixtures von `supabase/tests/promotions`): MS-01 Rechte, MS-02 Daten (automatische Aktion, Coupon heute, storniert und vor 40 Tagen, Bestellung ohne Rabatt, Betrieb B, Upselling-Anzeigen), MS-03 nur Inhaber und Admins, Prüfung des Zeitraums, MS-04 Zahlen von heute gesamt, je Aktion und je Code, keine Kundendaten, MS-05 Zeitraum und Zeitzone, MS-06 erstattete und fehlgeschlagene Zahlungen, MS-07 Upselling, MS-08 Mandantentrennung, MS-09 Kaufe X – bekomme Y, MS-10 Empfehlungs-Trichter und Trigger `referral`; `03_loyalty_costs.sql` LC-01 bis LC-07: Treueanteil (`loyalty_cost_allocation_v1`) gegen die Tabellen 3.4 und 3.6 des Scout-Berichts, gezählte Einheiten, Block Treueprogramm (Ist-Kosten, offene Ansprüche, Einlösequote, Treue-Erlös, Ampel), Rechte und keine Kundendaten.
