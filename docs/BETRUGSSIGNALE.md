# Betrugssignale und Prüfliste

Stand: 24.10.2026 (Plan Phase E, E1; Entscheidung F3: ja, 90 Tage, auch nach Kontolöschung). Migrationen: `supabase/migrations/202610241501_marketing_fraud_signals.sql` (Signale, Prüfliste, `quote_cart_v1`), danach `supabase/migrations/202610241803_marketing_fraud_phone_integration.sql` (`cart_promotions` mit E1, SMS und Prioritäten; laufende Definition siehe „Konflikte mit parallelen Änderungen“ unten). Admin: Marketing → Prüfliste (`apps/admin/src/FraudReview.tsx`, `apps/admin/src/fraudModel.ts`). Shop: `apps/ordering/src/cartQuote.ts` (Text `reward_review`; das Angebot `quote_cart_v1` legt dabei den Prüflisten-Eintrag an), Ordering-Worker `apps/ordering/src/worker.ts` (Zahlungs-Fingerabdruck). Tests: `supabase/tests/marketing_fraud/run.sh`, `node --test apps/admin/tests/fraud-review.test.mjs apps/ordering/tests/checkout-webhooks.test.mjs apps/ordering/tests/checkout-capture.test.mjs apps/ordering/tests/cart-quote.test.mjs`.

Ziel: Eine Person bekommt einen Neukundenvorteil oder eine Empfehlungsprämie einmal, nicht noch einmal mit einer zweiten E-Mail-Adresse. Dafür merkt sich die Plattform für jede Registrierung, Bestellung, Zahlung und Empfehlung verschlüsselte Prüfwerte und vergleicht sie, bevor ein solcher Vorteil gewährt wird. Wer zu einer anderen Person passt, bekommt ihn nicht automatisch: Bei klaren Treffern gilt er nicht, bei unklaren wartet das Konto in der Prüfliste auf die Entscheidung des Restaurants. Eine Bestellung wird dadurch nie blockiert; sie kostet dann nur den normalen Preis.

## Was gespeichert wird

`marketing_fraud_signals`, je Zeile eine Registrierung, Bestellung, Zahlung oder Empfehlung, mit HMAC-SHA256-Werten von:

| Wert | Normalisiert zu | Quelle |
|---|---|---|
| Anschluss | IPv4-Adresse oder IPv6-/64-Netz, wie bei den Bremsen (`docs/MISSBRAUCHSSCHUTZ.md`) | Header `cf-connecting-ip` der Shop-Anfrage; nie bei Anfragen der Worker (Service-Role), die tragen die Adresse des Workers |
| E-Mail | Kleinbuchstaben, „+Zusatz“ entfernt, bei Gmail zusätzlich Punkte entfernt und googlemail.com = gmail.com (`fraud_email_key`) | Anmelde-E-Mail des Kontos bzw. E-Mail der Bestellung |
| Telefon | Ziffern mit Ländervorwahl (`normalize_contact_phone`, wie bei den Limits) | Telefon bei der Registrierung bzw. der Bestellung |
| Lieferadresse | PLZ und Straßenzeile, Kleinbuchstaben, ä/ö/ü/ß ausgeschrieben, „straße“ = „str“, nur Buchstaben und Ziffern; die zweite Zeile (Etage, c/o) zählt nicht (`fraud_address_key`) | Lieferadresse der Bestellung |
| Zahlungsmittel | `stripe:<Karten-Fingerabdruck>` bzw. `paypal:<PayPal-Konto-ID>` | Ordering-Worker nach bestätigter Zahlung |

- **Nie Klartext.** Gespeichert ist nur der HMAC. Der Schlüssel (`marketing_fraud_secret`) entsteht in der Migration in der Datenbank, steht in keinem Code und wird von keiner Funktion herausgegeben, auch nicht an die Service-Role. Wer ihn kennte, könnte ausprobieren, ob eine bestimmte Adresse in den Signalen steht.
- **Je Restaurant getrennt.** Die Restaurant-ID ist Teil jedes HMAC. Derselbe Wert ergibt in zwei Restaurants verschiedene Prüfwerte; nichts lässt sich über Restaurants hinweg verknüpfen.
- **Wann.** Registrierung = die erste Kundenzeile eines Shop-Kontos in diesem Restaurant (`ensure_customer_account`, ruft der Shop direkt nach Registrierung oder erster Anmeldung mit Google/Apple). Bestellung = jede neue Bestellung (Trigger auf `orders`). Zahlung = `record_payment_fingerprint_v1` aus dem Worker. Empfehlung = `record_marketing_fraud_signal(..., 'referral_claim', ...)` aus C1. Bei der Migration bekommen die Bestellungen der letzten 90 Tage ihre Signale (ohne Anschluss, der ist im Nachhinein unbekannt).
- **Nie blockierend.** Scheitert das Speichern eines Signals, laufen Registrierung, Bestellung und Zahlung trotzdem weiter (Warnung `marketing fraud signal skipped` im Datenbank-Log, im Worker `payment_fingerprint_skipped`).

## Wer einen Vorteil bekommt

`reward_eligibility_v1(tenant, customer, context)` antwortet `eligible`, `held` oder `ineligible` mit Gründen. Verglichen wird mit allen gültigen Signalen anderer Identitäten: anderer Konten (auch gelöschter, siehe unten) und anderer Bestellungen, die weder storniert noch erstattet sind und deren Zahlung nicht fehlgeschlagen ist. Nicht verglichen wird mit dem eigenen Konto, der Bestellung selbst und Bestellungen mit genau derselben E-Mail-Adresse (eigene Gastbestellungen; die zählen für Neukunden-Aktionen schon nach der bisherigen Regel als frühere Bestellung).

| Ergebnis | Gründe |
|---|---|
| Entscheidung im Admin | `approved` (Freigegeben: immer `eligible`), `rejected` (Gesperrt: immer `ineligible`). Die letzte Entscheidung geht allem anderen vor. |
| `ineligible` | `email_match` (gleiche normalisierte E-Mail), `phone_match`, `address_match`, `payment_match`, `referrer_match` (Werber und Geworbener teilen irgendein Signal, auch den Anschluss außerhalb des Zeitfensters), `disposable_email` (Wegwerf-Domain aus `disposable_email_domains`, auch Subdomains), `phone_unverified` (siehe SMS-Bestätigung) |
| `held` | `connection_match` (ein anderes Konto oder eine andere Bestellung vom selben Anschluss in den letzten 7 Tagen; entfällt, wenn das Restaurant die Anschluss-Prüfung ausschaltet), `review_open` (das Konto steht offen in der Prüfliste) |

`context`: `email`, `phone`, `address`, `orderId`, `connection`, `relatedCustomerId` (bei Empfehlungen der Werber), `purpose`. Was fehlt, kommt aus der Bestellung (`orderId`), der Anmelde-E-Mail des Kontos und der aktuellen Anfrage. Die Funktion verrät Treffer und ist daher nur für die Datenbank selbst und die Service-Role aufrufbar, nie für Shop-Clients.

### Neukunden-Aktionen (B2)

Der Preislauf (`cart_promotions`) fragt für jede Aktion mit `audience = new_customers` zusätzlich `cart_reward_reason`:

- `ineligible` → Grund `not_new_customer` wie bisher (Bestellung mit Code: `coupon_not_available`, verrät also nicht, wer schon bestellt hat),
- `held` → neuer Grund `reward_review`; der Shop sagt „Dein Kundenkonto wird vom Restaurant noch geprüft; bis dahin gilt dieser Gutschein nicht.“ (Bestellung mit Code: Hinweis `coupon_reward_review`). Gibt das Angebot (`quote_cart_v1`) für ein angemeldetes Konto `reward_review` zurück, legt es einen offenen Prüflisten-Eintrag `reward_hold` an, falls das Konto noch keinen hat.
- Bestellungen eines Kontos, während sein Eintrag offen ist, bekommen den Neukundenvorteil nicht und werden am Eintrag vermerkt (`held_order_ids`). Solange der Eintrag offen oder freigegeben ist, zählen sie nicht als frühere Bestellung (bei Ablehnung schon).

Das Angebot (`quote_cart_v1`) kennt nur Anmelde-E-Mail und Anschluss, die Bestellung zusätzlich E-Mail, Telefon und Lieferadresse der Bestellung. Zeigt das Angebot den Rabatt und die Bestellung nicht mehr, greift der vorhandene Ablauf `price_changed`: Der Shop zeigt den Gesamtbetrag der Bestellung und der Kunde bestätigt ihn (`docs/PREISBERECHNUNG.md`). Buy X Get Y und Gratisprodukt mit Auswahl (B5) für Neukunden gehen über denselben Preislauf und dieselbe Regel.

### Empfehlungen (C1)

Die Empfehlungen (`docs/EMPFEHLUNGEN.md`, `202610241401_referrals.sql`) haben ihre eigenen Regeln (Selbstempfehlung, schon geworben, gleiche Verbindung, Gerät, Adresse, Kontakt). Diese Migration füllt deren Anschluss `referral_extra_hold_reasons(referral, order)` mit der gemeinsamen Prüfung:

- `reward_eligibility_v1` für den Geworbenen, mit dem Werbenden als `relatedCustomerId` und bei der qualifizierenden Bestellung mit deren `orderId` (dann zählen auch ihre Lieferadresse, ihr Zahlungsmittel und der Anschluss, von dem sie bestellt wurde).
- Ist er nicht `eligible`, wird die Belohnung angehalten, mit je einem Grund `fraud_<grund>` (z. B. `fraud_disposable_email`, `fraud_payment_match`, `fraud_connection_match`, `fraud_referrer_match`, `fraud_review_open`). Freigeben oder Ablehnen geschieht wie bei den anderen Haltegründen mit `review_referral_reward_v1`; „Freigeben“ des Kontos in der Prüfliste macht den Geworbenen für spätere Prüfungen wieder `eligible`.
- Bei der Registrierung mit Code zählt der Anschluss der Anfrage (der des Geworbenen). Bei der qualifizierenden Bestellung zählt nicht der Anschluss der Anfrage, denn die stellt das Personal beim Abschließen der Bestellung, sondern der Anschluss, von dem die Bestellung kam.
- Jede Registrierung mit Code ist ein Signal `referral_claim` (Trigger auf `referrals`).

### SMS-Bestätigung

`reward_phone_verified(tenant, customer)` bleibt absichtlich `null`: Die bestätigte Handynummer prüft die SMS-Bestätigung selbst (`202610241801_phone_verification.sql`, `docs/HANDYNUMMER_BESTAETIGUNG.md`) mit eigenen Gründen (`needs_verified_phone` in der Preisrechnung, `invitee_phone_unverified` / `referrer_phone_unverified` bei Empfehlungen). So verdoppelt die gemeinsame Prüfung den Handy-Check nicht als `phone_unverified`. Die Integration nach dem SMS-Merge liegt in `202610241803_marketing_fraud_phone_integration.sql` (`cart_promotions` und `referral_extra_hold_reasons`).

## Prüfliste (Marketing → Prüfliste)

Inhaber und Admins, wie Aktionen & Coupons. Ein Eintrag entsteht, wenn

| Grund | Wann |
|---|---|
| `registration_cluster` | ab dem 3. neuen Konto in 24 Std. vom selben Anschluss (das 3. und jedes weitere) |
| `account_match` | ein neues Konto ist nicht `eligible` (z. B. Gmail-Alias eines anderen Kontos, Telefon eines anderen Kontos, Wegwerf-Adresse, gleicher Anschluss) |
| `order_match` | die erste Bestellung eines Kontos, während eine Neukunden-Aktion läuft, ist nicht `eligible` (z. B. Lieferadresse oder Telefon einer anderen Person) |
| `reward_hold` | das Angebot im Shop hält eine Neukunden-Aktion an (`reward_review`, z. B. gleicher Anschluss wie eine spätere Bestellung eines anderen Kunden) |
| `payment_match` | eine Bestellung mit Neukunden-Rabatt wird mit einer Karte oder einem PayPal-Konto bezahlt, das schon eine andere Person benutzt hat. Der Rabatt dieser Bestellung ist dann schon gewährt; das Konto bekommt keinen weiteren. |
| `referral_match` | aus C1, siehe oben |

Je Konto ist höchstens ein Eintrag offen; ein Konto mit einer Entscheidung bekommt keinen neuen. Jeder Eintrag zeigt Konto, Grund, die passenden Werte als Art („E-Mail, Anschluss“) und zu wem er passt (Konto mit Name und E-Mail, Gastbestellung mit Nummer, „Gelöschtes Konto“). Werte selbst oder Prüfwerte zeigt er nie.

- **Freigeben** (`approved`), z. B. Mitbewohner, Familie, Mobilfunk-Anschluss: `reward_eligibility_v1` antwortet für das Konto `eligible` (Neukunden-Aktionen, Empfehlungen). Bestellungen, die das Konto aufgegeben hat, während der Eintrag offen war, zählen nicht als frühere Bestellung. Das Konto bekommt den Neukundenvorteil also bei der nächsten Bestellung, wenn es sonst keine frühere Bestellung hat (vor dem Eintrag, nach der Freigabe oder mit gleicher E-Mail-Adresse/Telefonnummer als Gast) und die Aktion es noch zulässt (z. B. „Neukunde seit höchstens N Tagen“). Wer den Vorteil schon bekommen hat (`payment_match`), bekommt keinen zweiten.
- **Sperren**: nie wieder ein Neukunden- oder Empfehlungsvorteil (`rejected`).
- **Wieder öffnen**: zurück auf offen.

Mit Notiz (höchstens 500 Zeichen). Jede Entscheidung steht im Audit-Protokoll (`fraud_review.decided`). Eine Entscheidung zu einem bestehenden Konto gilt, solange das Konto besteht; sonst läuft ein Eintrag nach 90 Tagen ab.

| Funktion | Was |
|---|---|
| `get_marketing_fraud_v1(tenant, status, limit, offset)` | `canEdit`, `settings` (`connectionCheck`), `counts` (`open`, `approved`, `rejected`), `reviews` (neueste zuerst; `status` `open`, `approved`, `rejected` oder `all`; `limit` 1 bis 100) mit `id`, `reason`, `signals`, `details`, `status`, `note`, `createdAt`, `decidedAt`, `expiresAt`, `accountDeleted`, `customer`, `order`, `matches` (höchstens 10: `customerId`, `customerName`, `customerEmail`, `orderId`, `orderNumber`, `orderName`, `deletedAccount`, `kinds`, `lastAt`), dazu `hasMore` |
| `decide_marketing_fraud_review_v1(tenant, review, status, note, source)` | `approved`, `rejected` oder `open`. Ablehnungen: `invalid decision` (`22023`), `review not found` (`P0002`), `review already open` (`23505`), Rolle `42501`. Antwort wie `get_marketing_fraud_v1(tenant, 'all')`. |
| `set_marketing_fraud_settings_v1(tenant, settings, source)` | `{"connectionCheck": true\|false}`, sonst nichts (`invalid settings`, `22023`). Audit `fraud_settings.updated` bei einer Änderung. |

`source` ist `admin_ui`, `api` oder `ai`; Admin, API-Client und KI nutzen dieselben Aufrufe.

## Einstellungen und Aufbewahrung

Fest (Entscheidung F3), für alle Restaurants gleich:

| Was | Wert |
|---|---|
| Aufbewahrung der Signale und Prüflisten-Einträge | 90 Tage ab Entstehung |
| nach Löschung des Kundenkontos | weiter aufbewahrt bis zum Ablauf der 90 Tage |
| gleicher Anschluss (`connection_match`) | in den letzten 7 Tagen |
| viele neue Konten (`registration_cluster`) | ab 3 vom selben Anschluss in 24 Std. |

Einstellbar ist je Restaurant nur `connectionCheck` (`marketing_fraud_settings`, im Admin „Gleichen Anschluss prüfen“, Standard an): Ausgeschaltet hält ein gleicher Anschluss nichts mehr an, gegen Fehlalarme durch geteiltes WLAN oder Mobilfunk (CGNAT). Für Empfehlungen (`referrer_match`) zählt der Anschluss trotzdem.

- Abgelaufene Signale zählen nie und werden laufend gelöscht (`purge_marketing_fraud_v1`, nebenbei im Mittel bei jedem 50. Signal; die Service-Role kann sie auch im Cron aufrufen).
- **Kontolöschung** (die Kundenzeile gelöscht oder das Shop-Konto in Supabase Auth entfernt): Signale und Einträge bleiben bis zum Ablauf (`account_deleted_at`) und zählen weiter, sonst könnte jemand sein Konto löschen und sich neu als Neukunde registrieren. Eine Entscheidung zu einem gelöschten Konto läuft spätestens 90 Tage nach der Löschung ab.

## Zahlungs-Fingerabdruck

- **Stripe:** Nach einem bezahlten `checkout.session.completed` bzw. `async_payment_succeeded`, das angewendet wurde, liest der Worker die Session mit `expand[]=payment_intent.latest_charge` vom verbundenen Konto und gibt `payment_method_details.card.fingerprint` an `record_payment_fingerprint_v1`. Nur mit gesetztem `STRIPE_SECRET_KEY`; andere Zahlarten (z. B. SEPA) haben keinen Karten-Fingerabdruck.
- **PayPal:** Nach erfolgreicher Erfassung die PayPal-Konto-ID des Zahlers aus der geprüften PayPal-Bestellung (`payment_source.paypal.account_id`, sonst `payer.payer_id`). Für Kartenzahlungen über PayPal gibt PayPal keinen Fingerabdruck heraus.
- Höchstens ein Zahlungssignal je Bestellung. Ein Fehler beim Lesen oder Speichern ändert nichts an der Zahlung.

## Datenschutzhinweis (Entwurf für die Datenschutzerklärung des Restaurants)

> **Schutz vor Missbrauch von Neukunden- und Empfehlungsvorteilen**
>
> Damit Neukundenrabatte, Gratisartikel und Empfehlungsprämien nur einmal pro Person gewährt werden, bilden wir bei der Registrierung eines Kundenkontos, bei Bestellungen, bei Zahlungen und bei Empfehlungen aus folgenden Daten jeweils einen verschlüsselten Prüfwert (HMAC-SHA256 mit einem geheimen Schlüssel): Ihrer IP-Adresse (bei IPv6 gekürzt auf das Netz), Ihrer E-Mail-Adresse (vereinheitlicht, z. B. ohne Punkte und „+Zusätze“ bei Gmail), Ihrer Telefonnummer, Ihrer Lieferadresse und – bei Kartenzahlung über Stripe bzw. Zahlung über PayPal – einer Kennung des Zahlungsmittels, die uns der Zahlungsdienstleister übermittelt (Stripe-Karten-Fingerabdruck, PayPal-Konto-ID). Die Daten selbst speichern wir dafür nicht; aus den Prüfwerten lassen sie sich nicht zurückrechnen. Wir vergleichen die Prüfwerte nur innerhalb unseres Restaurants, um festzustellen, ob ein Vorteil bereits von derselben Person in Anspruch genommen wurde. Passt ein Konto zu einer anderen Person, wird der Vorteil nicht oder erst nach einer Prüfung durch unsere Mitarbeitenden gewährt; Ihre Bestellung zum regulären Preis ist davon nicht betroffen. Eine automatisierte Entscheidung mit rechtlicher Wirkung im Sinne von Art. 22 DSGVO findet nicht statt.
>
> Rechtsgrundlage ist unser berechtigtes Interesse an der Verhinderung von Missbrauch unserer Rabatt- und Prämienangebote (Art. 6 Abs. 1 lit. f DSGVO). Die Prüfwerte werden 90 Tage nach ihrer Entstehung gelöscht. Damit ein gelöschtes Konto nicht für eine erneute Neukunden-Registrierung genutzt werden kann, bewahren wir sie auch nach Löschung Ihres Kundenkontos bis zum Ablauf dieser Frist auf. Sie können der Verarbeitung aus Gründen, die sich aus Ihrer besonderen Situation ergeben, widersprechen (Art. 21 DSGVO); Neukunden- und Empfehlungsvorteile können wir Ihnen dann allerdings nicht gewähren.

Der Entwurf ist kein Rechtsrat. Das Restaurant übernimmt ihn in seine Datenschutzerklärung (Admin → Rechtstexte, `docs/LEGAL_TEXTS.md`). Frist und Aufbewahrung nach Kontolöschung sind fest, der Text passt also für jedes Restaurant.

## Restgrenzen

Was diese Prüfung nicht verhindern kann:

- **Eine andere echte Identität.** Wer eine zweite E-Mail-Adresse bei einem anderen Anbieter, eine zweite Telefonnummer (Prepaid-SIM), eine andere Lieferadresse (Nachbar, Arbeit, Abholung statt Lieferung), eine andere Karte und einen anderen Anschluss (Mobilfunk statt WLAN, VPN) benutzt, ist von einer neuen Person nicht zu unterscheiden. Erst die SMS-Bestätigung (kp-sms-verify) bindet einen Vorteil an eine bestätigte Mobilnummer, und auch die lässt sich mit einer zweiten SIM umgehen.
- **Abholung ohne Telefon-Treffer.** Bei Abholung gibt es keine Lieferadresse; es bleiben E-Mail, Telefon, Anschluss und Zahlungsmittel. Barzahlung hat kein Zahlungsmittel-Signal.
- **Zahlungsmittel erst nach der Zahlung.** Der Karten-Fingerabdruck ist bei der Bestellung noch unbekannt. Der Rabatt der ersten Bestellung mit derselben Karte ist gewährt; erkannt wird es danach (`payment_match`), und das Konto bekommt keinen weiteren Vorteil. PayPal-Kartenzahlungen liefern keinen Fingerabdruck.
- **Anschluss ist unscharf.** Mobilfunk-Anbieter bündeln viele Kunden hinter einer IPv4-Adresse (CGNAT), Büros und WGs teilen einen Anschluss. Darum hält ein gleicher Anschluss nur an (Prüfliste) statt abzulehnen; Fehlalarme lassen sich mit abgeschalteter Anschluss-Prüfung vermeiden; ein angehaltenes Konto steht in der Prüfliste und bekommt nach „Freigeben“ den Vorteil bei der nächsten Bestellung. Ein Gerätemerkmal aus dem Browser gibt es bewusst nicht (`docs/MISSBRAUCHSSCHUTZ.md`).
- **Haushalte.** Mitbewohner oder Familie an derselben Adresse bekommen den Neukundenvorteil nur einmal, bis das Restaurant den zweiten freigibt.
- **Normalisierung.** „+Zusatz“ wird bei allen Anbietern entfernt, Punkte nur bei Gmail. Andere Alias-Dienste (eigene Domain mit Catch-all, Apple „E-Mail-Adresse verbergen“, Weiterleitungsdienste) sehen wie neue Adressen aus. Die Liste der Wegwerf-Domains ist nie vollständig; der Betreiber ergänzt sie per SQL (`insert into public.disposable_email_domains(domain) values ('…');`).
- **Gleichzeitige Bestellungen.** Zwei Konten, die in derselben Sekunde ihre erste Bestellung abschicken, sehen das Signal der anderen noch nicht.
- **Ablauf.** Nach 90 Tagen sind die Signale weg; danach ist dieselbe Person wieder unbekannt, außer über die bisherige Regel (frühere Bestellung mit gleicher E-Mail oder Telefonnummer, unbefristet).
- **Ein abgelehnter Gutschein schreibt nichts.** Lehnt die Bestellung einen Neukunden-Code ab, wird sie nicht angelegt und erzeugt keinen Prüflisten-Eintrag; den Eintrag gibt es bei der Registrierung, beim angehaltenen Angebot im Shop (`reward_hold`, nur für angemeldete Konten) oder bei einer Bestellung ohne Code.
- **Freigabe und Aktionsbedingungen.** Nach „Freigeben“ gelten die übrigen Bedingungen der Aktion weiter. Hat sie „Neukunde seit höchstens N Tagen“ und wartet das Konto länger in der Prüfliste, bekommt es den Vorteil auch nach der Freigabe nicht.
- **Registrierung bleibt möglich.** Ein zweites Konto lässt sich weiter anlegen (Supabase Auth registriert direkt); es bekommt nur keinen Neukunden- oder Empfehlungsvorteil und steht in der Prüfliste.

## Einrichtung und Abnahme

1. Migration `202610241501_marketing_fraud_signals.sql` einspielen (Staging zuerst, `docs/STAGING.md`). Sie erzeugt den Schlüssel und die Signale der Bestellungen der letzten 90 Tage.
2. Ordering-Worker deployen (Zahlungs-Fingerabdruck) und Admin deployen (Prüfliste).
3. Prüfen, dass die Supabase-API die Client-Adresse sieht (`rate_limit_diagnostics_v1`, `docs/MISSBRAUCHSSCHUTZ.md`); sonst fehlt das Anschluss-Signal (alles andere wirkt trotzdem).
4. Datenschutzhinweis oben in die Datenschutzerklärung übernehmen.
5. Admin → Marketing → Prüfliste erscheint für Inhaber und Admins.

### Konflikte mit parallelen Änderungen

Die laufende `cart_promotions`-Definition steht in `202611261001_coupon_requires_account.sql` (Körper von `202610241803_marketing_fraud_phone_integration.sql`, also `202610241802_cart_promotions_priority.sql` plus E1, mit „Nur mit Kundenkonto“, `docs/AKTIONEN_COUPONS.md`). Wer `cart_promotions` später neu definiert, übernimmt von dort die drei E1-Stellen (Berechnung von `v_reward_reason` vor der Schleife, `elsif ... v_reward_reason`, in `not_new_customer` die `held_order_ids` bei Status `open` und `approved` ausnehmen, bei `rejected` nicht). `quote_cart_v1` mit dem Prüflisten-Eintrag bei `reward_review` steht in `202610241501_marketing_fraud_signals.sql`; wer es später neu definiert, übernimmt diesen Block.
