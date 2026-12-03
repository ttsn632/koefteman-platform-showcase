# Empfehlungen (Freunde werben)

Stand: 20.11.2026 (Plan Phase C, C1: Server-Kern, C2: Admin und Kundenkonto; 2-€-Angebot im Shop, Angebot für Kunden mit Konto, Teilnahmebedingungen, Werbung auf der Startseite). Migrationen: `supabase/migrations/202610241401_referrals.sql`, `supabase/migrations/202610241901_referral_admin_rpc.sql`, `supabase/migrations/202611181401_referral_welcome_offer.sql`. Tests: `supabase/tests/referrals/run.sh`, `supabase/tests/referral_admin/run.sh`, `supabase/tests/referral_welcome/run.sh`, `apps/admin/tests/referrals.test.mjs`, `apps/ordering/tests/referral.test.mjs`, `apps/ordering/tests/referral-offer.test.mjs`, `apps/ordering/tests/account-shop.test.mjs`.

Ablauf: Jedes Kundenkonto hat einen eigenen Empfehlungscode. Der Kunde gibt seinen Link weiter, der Freund registriert sich damit (`claim_referral_v1`) und bestellt. Sobald die erste Bestellung des Freundes mit mindestens dem Mindestbestellwert **abgeschlossen** ist (Abholung abgeholt, Lieferung geliefert, Zahlung weder erstattet noch fehlgeschlagen), bekommt der Werbende seine Belohnung als **persönlichen Gutscheincode**. Die Texte im Shop (Freunde werben, Hinweis nach dem Claim, Teilnahmebedingungen) nennen nur die abgeholte Bestellung, weil die Coupons nur für Abholung gelten; der Server zählt weiterhin auch eine gelieferte. Der Freund bekommt nur dann etwas, wenn das Restaurant eine Willkommens-Belohnung einstellt (Standard: aus).

## Datenmodell

| Tabelle | Inhalt |
|---|---|
| `referral_settings` | Je Restaurant: `is_enabled`, `min_order_cents` (Warenwert vor Rabatten, wie der Mindestbestellwert der Aktionen; 0 = jede Bestellung), `referrer_promotion_id` (Belohnung des Werbenden), `invitee_promotion_id` (optionale Belohnung des Freundes, `null` = keine), `member_promotion_id` (optionales Angebot für Kunden mit Konto, `null` = keins) mit `member_offer_since` (Beginn des Angebots, siehe unten), Bremse `max_rewards_per_period` je `reward_period_days` (Standard 5 in 30 Tagen, `null` = keine Bremse), `requires_approval` (jede Belohnung erst nach Freigabe). Eingeschaltet braucht eine Belohnung des Werbenden. |
| `referral_codes` | Ein Code je Kundenkonto (8 Zeichen ohne verwechselbare Zeichen), eindeutig je Restaurant. Bestehende Konten haben ihren alten `customers.referral_code` übernommen, wenn er passt; neue Konten bekommen ihren Code beim Anlegen (Trigger). `customers.referral_code` wird nicht mehr gelesen. |
| `referrals` | Wer wen geworben hat: höchstens eine Empfehlung je Freund (auch nicht mit derselben E-Mail, Telefonnummer oder demselben Gerät über ein zweites Konto), Status, Halte-Gründe, die qualifizierende Bestellung und `decision` (`cancelled` = storniert, `fraud` = Betrug, von Hand im Admin; dann ist der Status `rejected`). |
| `referral_reward_grants` | Die Belohnungen: `held` (wartet auf Freigabe, noch kein Code), `active` (hat ihren Code), `revoked` (widerrufen, bevor der Code benutzt wurde: Storno/Erstattung der Bestellung oder Admin-Storno/Betrug), `rejected` (abgelehnt). Je Empfehlung und Empfänger höchstens eine wartende oder aktive Belohnung: **nie doppelt belohnt**. |
| `referral_claim_refusals` | Warum eine Registrierung mit Code abgelehnt wurde (`self_referral`, `already_referred`, `not_new_customer`), je Konto und Code die letzte Ablehnung. Nur für Inhaber und Admins; wird mit dem Konto gelöscht. |
| `referral_member_offers` | Das Angebot für Kunden mit Konto: je Kundenkonto und Angebots-Aktion höchstens ein persönlicher Einmal-Code (`coupon_code_id`, wie die Belohnungen `is_referral_reward`). Wird mit dem Konto gelöscht (unbenutzter Code mit, benutzter ausgeschaltet). Nur Inhaber und Admins lesen; geschrieben nur von `take_member_offer_v1`. |
| `referral_signals` | HMAC von Gerät und Verbindung, die ein Kunde bei den Empfehlungs-RPCs benutzt hat, 90 Tage, auch nach Löschung des Kontos (dann ohne Kundenbezug). Nie im Klartext. |

Alle Tabellen haben `tenant_id`, RLS und zusammengesetzte Fremdschlüssel. Lesen dürfen Inhaber und Admins des Restaurants; Signale liest niemand über die API. Geschrieben wird nur über die RPCs und Trigger.

**Status einer Empfehlung:** `pending` (wartet auf die qualifizierende Bestellung), `held` (Belohnung wartet auf Freigabe), `rewarded`, `limit_reached` (Bremse: keine Belohnung), `rejected` (abgelehnt, storniert oder Betrug, keine spätere Belohnung).

## Belohnung = persönlicher Code einer Coupon-Aktion

Die Belohnung ist eine **Coupon-Aktion** aus Marketing → Aktionen & Coupons (`docs/AKTIONEN_COUPONS.md`), die als Vorlage dient. Jede Belohnung ist ein neuer Code dieser Aktion (`REF-` und 10 Zeichen, `max_uses = 1`). Art, Wert, Filter, Mindestbestellwert, Laufzeit und Kombination bestimmt also die Aktion; eine Gratis-Speise ist z. B. ein Coupon vom Typ `free_product` (Gratisprodukt) oder ein fester Betrag auf das Produkt. Der Preislauf bleibt unverändert.

- **Persönlich:** Nur das Kundenkonto, dem die Belohnung gehört, kann den Code einlösen. Eine Bestellung mit dem Code von einem anderen Konto oder als Gast lehnt das Bestell-RPC mit `coupon_not_available` ab. Das Angebot (`quote_cart_v1`) prüft den Besitzer nicht, wie bei den Limits je Kunde entscheidet die Bestellung.
- **Konto gelöscht:** Wird das Konto des Werbenden oder des Freundes gelöscht, verschwinden Empfehlung und Belohnung; ein noch nicht benutzter Belohnungscode wird mit gelöscht, ein benutzter ausgeschaltet. Er bleibt als Belohnungscode markiert (`coupon_codes.is_referral_reward`), also gilt für ihn weiter, was unten zum Coupon-Admin steht: Er lässt sich dort nicht wieder einschalten. So wird daraus nie ein Code, den jeder einlösen kann.
- **Coupon-Admin:** Belohnungscodes erscheinen nicht in der Code-Liste der Aktion, lassen sich dort weder ändern noch löschen und zählen nicht gegen die 1000 Codes je Restaurant. Eine Aktion, die als Belohnung eingestellt ist oder schon Belohnungen hat, lässt sich nicht löschen (`promotion in use`); ausschalten geht (dann gelten ihre Codes nicht).

## Qualifizierung, Storno, Bremse

Trigger `orders_referral_status` auf Status- und Zahlungswechsel:

- Abgeschlossen wird eine Bestellung des Freundes, die **nach** der Registrierung mit dem Code angelegt wurde und deren Warenwert mindestens `min_order_cents` ist: Die Belohnung entsteht einmal. Eine kleinere oder spätere Bestellung ändert nichts. Ausgeschaltetes Programm oder ausgeschalteter Code des Werbenden: keine Belohnung.
- **Storno vor der Belohnung:** Die Bestellung wird nie abgeschlossen, also keine Belohnung; die Empfehlung wartet weiter.
- **Storno, Erstattung oder fehlgeschlagene Zahlung danach:** Eine wartende Belohnung und eine aktive, deren Code noch keine (zählende) Bestellung benutzt, werden widerrufen (Code aus). Die Empfehlung wartet dann wieder, die nächste qualifizierende Bestellung belohnt neu. Ist der Code schon von einer Bestellung benutzt, bleibt die Belohnung, der Code wird aber trotzdem ausgeschaltet: Wird diese Bestellung später storniert, lässt er sich nicht noch einmal einlösen.
- **Bremse:** Hat der Werbende in den letzten `reward_period_days` Tagen schon `max_rewards_per_period` wartende oder aktive Belohnungen, wird nichts vergeben (`limit_reached`).

## Angebot im Shop (2 € für den Freund)

Ist das Programm an und hat ein angemeldeter Kunde ein einlösbares Angebot mit einem Produkt, das der Shop gerade verkauft, zeigt der Shop ganz oben über den Menüs ein Banner im Stil der Menü-Banner (`apps/ordering/src/ReferralOffer.tsx`, `referral.ts` `shopOffer`). Angebote, in dieser Reihenfolge:

1. die **Willkommens-Belohnung** eines geworbenen Freundes (Status `available`, mit Code),
2. sonst das **Angebot für Kunden mit Konto** (unten).

Das Produkt kommt aus der Coupon-Aktion (`productIds`: bei Gratisprodukt und Buy X Get Y die Prämien-Produkte, sonst die eingeschlossenen Produkte des Filters; Kategorien, ausgeschlossene, nicht verfügbare und ausverkaufte Produkte nicht). Ohne Produkt kein Banner (der Code steht weiter unter Mein Konto). Ein Tipp öffnet einen Dialog („Dein Köfte-Brötchen für 2 €“) mit **Ab in den Wagen**: Der Code kommt ins Gutscheinfeld, ein Stück des Produkts in den Warenkorb (wenn es noch nicht drin ist; braucht es eine Auswahl oder ist es ein Menü, öffnet sich sein Fenster), und der Warenkorb zeigt den Preis des Servers. Steht der Code im Warenkorb, verschwindet das Banner; nach der Bestellung ist das Angebot eingelöst und kommt nicht wieder.

Der Preis im Banner und im Dialog ist der Preis eines Stücks mit dem Coupon (`offerPriceCents`: fester Betrag, Prozent oder Gratisprodukt; ohne Preis, wenn ein Stück den Mindestbestellwert des Coupons nicht erreicht). Das Bild eines Betriebs (`OFFER_IMAGES`, für Köfteman `apps/ordering/public/images/angebote/koefte-broetchen-2-euro.webp`, „2 € statt 5,50 €“) erscheint nur, solange Preis und alter Preis genau dem Bild entsprechen; sonst zeichnet der Shop das Banner aus den Daten (Produktname, Preis, alter Preis). So verspricht das Bild nie etwas, das die Einstellungen nicht geben.

## Werbung auf der Startseite

Ist das Programm an und hat es eine Belohnung des Werbenden, zeigt der Shop jedem Besucher (auch Gästen) ganz oben über den Menüs eine Karte „Freunde werben“ im Stil der Menü-Banner (`ReferralOffer.tsx` `ReferralPromoCard`, `referral.ts` `referralPromo`), außer wer gerade das persönliche Angebots-Banner (oben) sieht: Das sagt dasselbe, zwei Karten wären doppelt. Wer sein Angebot schon eingelöst hat oder keins bekommt, sieht die Karte. Ist das Programm aus, gibt es keine Karte.

Was beide bekommen, kommt aus den eingestellten Coupons, nie aus dem Code: der Freund das Produkt der Willkommens-Belohnung mit dem Preis eines Stücks (wie beim Banner, `offerPriceCents`; verkauft der Shop das Produkt gerade nicht, die Bezeichnung des Coupons), der Werbende die Bezeichnung seiner Belohnung. Das Bild eines Betriebs (`PROMO_IMAGES`, für Köfteman `apps/ordering/public/images/angebote/freunde-werben-2-euro-5-euro.webp`, „Dein Freund zahlt 2 € fürs Köfte-Brötchen (statt 5,50 €), du bekommst 5 € Gutschein“, Inhaber 20.11.2026) erscheint nur, solange Preis des Freundes, alter Preis und der Gutschein des Werbenden (fester Betrag aufs Ganze) genau dem Bild entsprechen; sonst zeichnet der Shop die Karte aus den Daten und schreibt darunter, was beide bekommen.

**Jetzt Freunde einladen** öffnet Mein Konto → Freunde werben. Gäste sehen zuerst die Anmeldung mit dem Hinweis, dass sie danach dort ihren Link finden; nach dem Einloggen auf der Seite öffnet sich „Freunde werben“ wie mit einem Tipp auf den Reiter (mit Geräte-ID). Eine Anmeldung über Google/Apple oder die Bestätigungs-E-Mail einer neuen Registrierung öffnet das Konto wie sonst. Ist das Programm inzwischen aus oder lädt es nicht, öffnet das Konto wie sonst mit den Bestellungen.

## Angebot für Kunden mit Konto

Auch wer schon ein Kundenkonto hat (Inhaber, 18.11.2026), bekommt das Angebot einmal: `member_promotion_id` ist eine Coupon-Aktion. Wählt der Inhaber sie aus, merkt sich der Server den Zeitpunkt (`member_offer_since`, im Admin-Snapshot und im Protokoll `memberOfferSince`); er bleibt, solange dieselbe Aktion gewählt ist (auch wenn das Programm zwischendurch aus ist), wird bei einer anderen Aktion neu gesetzt und mit „kein Angebot“ gelöscht. Nur Konten, die zu diesem Zeitpunkt schon bestanden, bekommen das Angebot: maßgeblich ist das frühere von Kundenzeile (`customers.created_at`) und Registrierung (`auth.users.created_at`), denn die Kundenzeile entsteht erst bei der ersten angemeldeten Anfrage; eine Registrierung in einem anderen Shop der Plattform zählt mit (Inhaber: vernachlässigbar). Später angelegte Konten bekommen das 2-€-Angebot nur über den Link eines Freundes (Willkommens-Belohnung, sofern eingestellt; sonst gar nicht), sonst könnte jede neue E-Mail-Adresse es ohne Empfehlung holen. Solange das Programm an ist und die Aktion aktiv ist und läuft, zeigt `get_my_referral_v1` jedem solchen angemeldeten Konto `memberOffer` (`status` `available`, noch ohne Code). Erst **Ab in den Wagen** ruft `take_member_offer_v1`: Das Konto bekommt einmal einen persönlichen Einmal-Code der Aktion (`REF-…`, wie die Belohnungen nur mit diesem Konto einlösbar, Gäste und andere Konten lehnt die Bestellung mit `coupon_not_available` ab). Laden allein vergibt nichts; so wird ein Freund, der sich über einen Link registriert, zuerst geworben (Willkommens-Belohnung). Ein 2-€-Angebot je Konto: Ein Konto mit Willkommens-Belohnung bekommt kein Konto-Angebot, und ein Konto, das das Konto-Angebot genommen hat, bekommt beim späteren Claim eines Links keine Willkommens-Belohnung (`referral_grant`); die Empfehlung wird trotzdem gespeichert, der Werbende wird für die erste Bestellung belohnt. Wählt der Inhaber später eine andere Aktion, gibt es diese wieder einmal je Konto (für Konten, die beim Wechsel schon bestanden).

**Einrichten (Admin):**

1. Marketing → Aktionen & Coupons: Coupon-Aktion „Köfte-Brötchen für 2 €“ anlegen: Typ fester Betrag 3,50 € (5,50 € − 2,00 €), Filter nur das Produkt Köfte-Brötchen, kein Mindestbestellwert, **Limit je Kunde 1** (dann zählt auch dieselbe E-Mail oder Telefonnummer über ein zweites Konto), nicht kombinierbar. Öffentliche Bezeichnung z. B. „Köfte-Brötchen für 2 €“. Einen Code braucht sie nicht (die persönlichen Codes entstehen von selbst).
2. Coupon-Aktion „5 € Gutschein“ für den Werbenden anlegen (fester Betrag 5 €, Bedingungen nach Wunsch).
3. Marketing → Empfehlungen: Belohnung des Werbenden = „5 € Gutschein“, Willkommens-Belohnung = „Köfte-Brötchen für 2 €“, **Angebot für bestehende Kundenkonten** = dieselbe Aktion „Köfte-Brötchen für 2 €“, Mindestbestellwert leer (= jede Bestellung), Bremse 5 in 30 Tagen, dann **Freunde werben aktiv** einschalten.

Bis zum Einschalten zeigt der Shop nichts davon (auch keine Karte auf der Startseite).

## Nach der Bestellung

Auf der Bestellbestätigung (Barzahlung in der Kasse und Rückkehr von Stripe/PayPal, sobald bezahlt) zeigt der Shop angemeldeten Kunden mit Code, solange das Programm an ist, einen Dialog „Werbe jetzt deine Freunde“: was der Kunde für jede erste Bestellung eines Freundes bekommt und was der Freund bekommt, jeweils mit den Bezeichnungen der eingestellten Coupons (nichts fest im Code), dazu **Per WhatsApp teilen** (der fertige Text wie unter „Freunde werben“) und **Später**. Höchstens einmal am Tag je Konto (`localStorage` `koefteman.ordering.referral-prompt.v1`: Code und Tag, auf `/cookies` gelistet); ohne lesbaren Speicher gar nicht. Gäste sehen ihn nicht.

## Teilnahmebedingungen

Eigene Seite `/freunde-werben-bedingungen` (`ReferralTermsPage.tsx`, `referral.ts` `referralTerms`), nicht in AGB oder Datenschutzerklärung (die liefert der Rechtstext-Anbieter des Betriebs). Der Text entsteht aus den Einstellungen: persönlicher Link, Willkommens-Angebot und Angebot für Kunden mit Konto (Bezeichnung und Bedingungen des Coupons: einmal, nur mit dem eigenen Konto, Mindestbestellwert, kombinierbar, Ende der Aktion; nur wer sich vor Beginn des Angebots registriert hatte; mit Willkommens-Belohnung nur eines der beiden Angebote je Konto, ohne sie bekommen später angelegte Konten keins), Belohnung des Werbenden je erster abgeschlossener Bestellung eines Freundes (mit oder ohne Mindestbestellwert), keine Barauszahlung, wer als neu gilt, Selbstempfehlungen ausgeschlossen, Bremse, Storno und Missbrauch, Änderung und Ende, Anbieter mit Name und Adresse des Betriebs. Ist das Programm aus, steht dort nur „Freunde werben ist gerade nicht aktiv.“ Verlinkt im Fußbereich (nur solange das Programm an ist), unter Mein Konto → Freunde werben, im Angebots-Dialog und im Dialog nach der Bestellung.

## Missbrauchsregeln

Abgelehnt bei der Registrierung (`claim_referral_v1`). Der Shop bekommt für jede Ablehnung, die Kontaktdaten vergleicht, nur den neutralen Grund `referral_not_available` (wie `coupon_not_available` bei den Aktionen), damit niemand über ein Konto mit fremder Telefonnummer oder E-Mail erfährt, ob diese schon bestellt hat oder geworben wurde. Text im Shop (C2): „Diese Empfehlung kann für dieses Konto nicht genutzt werden.“ Den genauen Grund sehen nur Inhaber und Admins (`list_referral_refusals_v1`):

| Grund (nur Admin) | Bedeutung |
|---|---|
| `self_referral` | gleiches Konto, gleiche E-Mail (Groß/klein, `+zusatz`, bei Gmail ohne Punkte, `googlemail.com` = `gmail.com`), gleiche Telefonnummer (normalisiert wie bei den Aktionen) oder ein Gerät, das der Werbende benutzt hat |
| `already_referred` | dieses Konto oder seine E-Mail, Telefonnummer oder sein Gerät wurde schon geworben (dieselbe Empfehlung noch einmal antwortet `claimed`) |
| `not_new_customer` | es gibt schon eine Bestellung mit diesem Konto, dieser E-Mail (auch als Alias, z. B. Gmail mit Punkten oder `+zusatz`) oder Telefonnummer, die weder storniert, erstattet noch fehlgeschlagen ist |
| `unknown_code`, `disabled` (auch im Shop) | kein aktiver Code dieses Restaurants, Programm aus oder Restaurant inaktiv |

**Angehalten zur Freigabe** (statt automatisch vergeben), mit Grund in `hold_reasons`:

| Grund | Bedeutung |
|---|---|
| `same_connection` | gleiche Verbindung (IPv4-Adresse oder IPv6-/64) wie der Werbende |
| `device_seen` | das Gerät hat schon ein anderes Konto benutzt |
| `same_address` | Lieferadresse der qualifizierenden Bestellung = Adresse oder frühere Lieferadresse des Werbenden (Straße und PLZ normalisiert, „Straße“ = „Str.“) |
| `address_seen` | diese Lieferadresse hatte vor der Registrierung schon eine Bestellung eines anderen Kunden |
| `same_contact` | E-Mail (als Postfach normalisiert wie oben) oder Telefonnummer der qualifizierenden Bestellung = Konto-E-Mail, Anmelde-E-Mail, Telefonnummer oder eine Bestellung des Werbenden |
| `contact_seen` | diese E-Mail oder Telefonnummer der Bestellung hatte vor der Registrierung schon eine Bestellung eines anderen Kunden (auch als Gast) |
| `invitee_phone_unverified` | die Bestätigung der Handynummer ist eingeschaltet (`docs/HANDYNUMMER_BESTAETIGUNG.md`) und das geworbene Konto hat keine bestätigte Nummer (Prämie des Geworbenen und des Werbenden) |
| `referrer_phone_unverified` | ebenso, der Werbende hat bei der qualifizierenden Bestellung keine bestätigte Nummer |
| `manual_review` | `requires_approval` ist eingeschaltet |
| `fraud_<grund>` | die gemeinsame Betrugsprüfung (E1, `docs/BETRUGSSIGNALE.md`) hält den Geworbenen an, z. B. `fraud_disposable_email`, `fraud_payment_match`, `fraud_connection_match`, `fraud_referrer_match` |

Inhaber und Admins geben frei oder lehnen ab (`review_referral_reward_v1`). Freigegeben bekommt die Belohnung ihren Code; abgelehnt ist die Empfehlung beendet.

**Geräte:** Solange das Programm an ist, schickt der Shop mit `claim_referral_v1` und beim Öffnen von „Freunde werben“ mit `get_my_referral_v1` eine zufällige Geräte-ID (16 bis 200 Zeichen, auf dem Gerät gespeichert). Ohne ID fehlt dieses Signal; `get_my_referral_v1` ohne ID speichert gar keinen Prüfwert (auch keinen der Verbindung). Die Prüfwerte von Gerät und Verbindung des Werbenden entstehen und werden nur erneuert, wenn er „Freunde werben“ öffnet (nicht schon beim Laden von Mein Konto).

**Grenzen (ehrlich):** Wer eine neue E-Mail, eine neue Telefonnummer, ein anderes Gerät (oder gelöschte Geräte-ID) und eine andere Verbindung benutzt und an eine andere Adresse liefern lässt, wird nicht erkannt. Gemeinsame WLANs oder Mobilfunk-NAT halten auch echte Freunde an (deshalb nur Freigabe statt Ablehnung). Die E-Mail im Kundenkonto ändert der Kunde ohne Nachweis; verglichen werden Anmelde-E-Mail und Konto-E-Mail. Kopiert der Werbende den Link einmal und öffnet „Freunde werben“ mehr als 90 Tage lang nicht, sind seine Geräte- und Verbindungs-Prüfwerte gelöscht: Ein späterer Claim vom gleichen Gerät oder derselben Verbindung wird dann weder als Selbstempfehlung abgelehnt noch wegen `same_connection` angehalten. Die bestätigte Handynummer prüft `referral_extra_hold_reasons` schon (`202610241801_phone_verification.sql`, Gründe oben), sobald der Betreiber die Bestätigung einschaltet. Kartenfingerabdruck, Wegwerf-E-Mail-Domains und Verbindungs-Cluster prüft die gemeinsame Betrugsprüfung (E1, `reward_eligibility_v1`) über denselben Anschluss; Treffer halten die Belohnung mit Gründen `fraud_…` an (`docs/BETRUGSSIGNALE.md`).

## Admin: Marketing → Empfehlungen (C2)

Nur Inhaber und Admins (`apps/admin/src/ReferralSettings.tsx`, Client `referralModel.ts`), dieselben auditierten RPCs wie API und KI:

- **Kacheln:** Eingeladen, Qualifiziert (erste Bestellung ab Mindestwert abgeschlossen), Belohnt, Zur Prüfung (wartende Belohnungen), Widerrufen (mit Zahl Betrug / storniert).
- **Einstellungen:** an/aus, Mindestbestellwert (leer oder 0 = jede Bestellung), Belohnung des Werbenden (ein Coupon aus Aktionen & Coupons), optionale Willkommens-Belohnung des Freundes (Standard: keine), optionales Angebot für bestehende Kundenkonten (Standard: keins; nur Konten, die beim Einschalten schon registriert waren), Bremse (höchstens N Belohnungen je Werbendem in D Tagen), „Jede Belohnung prüfen“.
- **Kachel Konto-Angebot**, sobald Kunden das Angebot für Kunden mit Konto genommen haben: wie viele, davon eingelöst.
- **Empfehlungen:** neueste zuerst, Filter Alle / Zur Prüfung / Warten / Belohnt / Bremse / Abgelehnt. Je Zeile Werbender (Name, Code), Freund (Name), Status, Prüfgründe auf Deutsch, qualifizierende Bestellung (öffnet sie), Belohnungen mit Code und ob eingelöst. Kontaktdaten stehen nicht in der Liste.
- **Aktionen:** *Freigeben* / *Ablehnen* einer wartenden Belohnung (auch der Willkommens-Belohnung), *Stornieren* (Storno: Empfehlung beendet, offene Belohnungen abgelehnt bzw. widerrufen, ihre Codes aus; eine schon eingelöste bleibt, ihr Code wird ausgeschaltet), *Betrug* (wie Storno, endgültig; geht auch nach Storno oder Ablehnung).
- **Abgelehnte Registrierungen** mit dem genauen Grund.

Verdächtige Fälle (Halte-Gründe oben) werden nie automatisch belohnt: Sie stehen unter „Zur Prüfung“, bis jemand freigibt oder ablehnt.

## Kundenkonto: Freunde werben (C2)

Im Shop unter Mein Konto → „Freunde werben“ (nur wenn das Programm an ist; `apps/ordering/src/referral.ts`, `ReferralViews.tsx`):

- eigener Link `https://<Shop>/?ref=<CODE>` und Code, **Link teilen** (Web Share API, sonst in die Zwischenablage), Link und Code kopieren; was der Freund tun muss (registrieren, erste Bestellung ab Mindestwert abgeholt) und was beide bekommen.
- **Per WhatsApp teilen:** öffnet `https://api.whatsapp.com/send?text=…` in einem neuen Tab (auf dem Handy die WhatsApp-App, am Computer WhatsApp Web) mit fertigem Text und dem eigenen Link, z. B. „Hol dir was Leckeres bei Köfteman! Registrier dich über meinen Link und bestell auf koefteman.de: https://koefteman.de/?ref=CODE“. Die Willkommens-Belohnung des Freundes steht nur darin, wenn das Restaurant eine eingestellt hat; die eigene Belohnung und der Mindestwert nicht. Ohne Emoji und nicht über `wa.me`: WhatsApp macht aus Emoji im Text sonst „�“. Der Kunde wählt den Kontakt in WhatsApp selbst; der Server schickt nichts, nichts wird gezählt oder hochgeladen.
- **Deine Einladungen:** je Einladung nur Datum und Status (wartet auf erste Bestellung, wird geprüft, belohnt, ohne Belohnung). Kein Name, keine E-Mail, keine Telefonnummer des Freundes: Der Server schickt diese Daten nicht (`get_my_referral_v1` → `invites`), der Shop zeigt auch sonst nur Datum und Status.
- **Deine Belohnungen** mit Code (persönlich, einmal) und Status.

**Einladungslink:** Öffnet jemand `/?ref=CODE`, merkt sich der Shop den Code (`localStorage` `koefteman.ordering.referral.v1`, höchstens 30 Tage), nimmt `ref` aus der Adresse und öffnet Mein Konto mit der Registrierung und einem Hinweis zur Einladung. Sobald der Kunde angemeldet ist (Konto oder Kasse), schickt der Shop `claim_referral_v1` mit dem Code, einmal, und zeigt die Antwort; abgelehnt immer nur „Diese Empfehlung kann für dieses Konto nicht genutzt werden.“ Die Kasse wartet vor dem Bestell-RPC auf diesen Claim, damit die erste Bestellung zählt. Die Bestätigungs-E-Mail der Registrierung (Konto und Kasse) führt mit gemerktem Code auf `/?ref=CODE`, damit der Code auch erhalten bleibt, wenn die E-Mail in einem anderen Browser geöffnet wird (z. B. Link in WhatsApp geöffnet, E-Mail in Safari); die Redirect URLs `https://<Host>/**` (`docs/AUTH_RECOVERY.md`) decken das ab. Die Geräte-ID (`localStorage` `koefteman.ordering.device.v1`, zufällig) schreibt und schickt der Shop nur beim Claim eines Einladungslinks und beim Öffnen von „Freunde werben“, solange das Programm an ist. Beim Laden von Mein Konto schickt er `get_my_referral_v1` ohne Geräte-ID; dann speichert der Server weder Geräte- noch Verbindungs-Prüfwert. Beide Einträge stehen auf der Seite `/cookies` (`STORAGE_INVENTORY`).

## RPCs

| Funktion | Wer | Was |
|---|---|---|
| `claim_referral_v1(tenant, code, deviceId)` | angemeldete Kunden | Registrierung mit Code. Legt das Kundenkonto an, wenn es fehlt. `{"claimed": true, "status", "minOrderCents"}` oder `{"claimed": false, "reason"}`: `unknown_code`, `disabled` oder `referral_not_available` (Gründe oben). Mit Willkommens-Belohnung entsteht sie hier (angehalten, wenn die Registrierung verdächtig ist). |
| `get_my_referral_v1(tenant, deviceId)` | Gäste und Kunden | `enabled`, `signedIn`, `minOrderCents`, `maxRewardsPerPeriod`, `rewardPeriodDays`, `referrerReward` / `inviteeReward` / `memberReward` (`label`, `type`, `percent`, `amountCents`, `minOrderCents`, `combinable`, `endsAt`, `rewardPercent`, `productIds`). Angemeldet auch `memberOffer` (diese Felder plus `status` `available`/`redeemed`/`unavailable` und `code`, solange einlösbar und genommen; `null` ohne Angebot für dieses Konto); jede eigene Belohnung trägt dieselben Coupon-Felder. Angemeldet zusätzlich `code`, `stats` (`invited`, `pending`, `rewarded`, `held`), `invites` (die eigenen Einladungen, höchstens 100: nur `claimedAt` und `status` `pending`, `review`, `rewarded` oder `closed`), `rewards` (`id`, `recipient`, `code` (nicht solange angehalten), `label`, `status`: `held`, `available`, `redeemed`, `unavailable`, `revoked`, `rejected`, `createdAt`) und `referredBy` (`status`, `claimedAt`). Keine Namen oder Kontaktdaten anderer. Den Link baut der Shop aus dem Code. Prüfwerte von Gerät und Verbindung nur mit `deviceId`. |
| `take_member_offer_v1(tenant)` | angemeldete Kunden | Nimmt das Angebot für Kunden mit Konto: vergibt einmal den persönlichen Code und antwortet wie `memberOffer`; `null`, wenn das Programm aus ist oder es für dieses Konto keins gibt. Abgemeldet `42501`. |
| `get_referral_program_v1(tenant)` | Inhaber, Admins | `canEdit`, `settings` (Standardwerte ohne Zeile, auch `memberPromotionId` und `memberOfferSince`), `stats` (Codes, Empfehlungen je Status, `qualified`, `cancelled`, `fraud`, Belohnungen aktiv/eingelöst/angehalten/widerrufen, `memberOffers`, `memberOffersRedeemed`). |
| `save_referral_settings_v1(tenant, settings, source)` | Inhaber, Admins | Alle Felder: `isEnabled`, `minOrderCents`, `referrerPromotionId`, `inviteePromotionId`, `maxRewardsPerPeriod`, `rewardPeriodDays`, `requiresApproval`; dazu optional `memberPromotionId` (fehlt er, bleibt das Angebot für Kunden mit Konto, wie es ist). Ablehnungen: `invalid referral settings`, `unknown promotion`, `not a coupon promotion` (`22023`), Rolle `42501`. |
| `list_referrals_v1(tenant, status, limit, offset)` | Inhaber, Admins | Neueste zuerst, `status` auch `review` (eine Belohnung wartet auf Freigabe): Status, `decision`, Halte-Gründe, Werbender (Name, Code), Freund (Name), qualifizierende Bestellung, Belohnungen mit Code und ob eingelöst; `hasMore`. Keine Kontaktdaten. |
| `list_referral_refusals_v1(tenant, limit, offset)` | Inhaber, Admins | Abgelehnte Registrierungen, neueste zuerst: Zeitpunkt, genauer Grund, Werbender (Name, Code), Freund (Name); `hasMore`. Keine Kontaktdaten. |
| `review_referral_reward_v1(tenant, reward, approve, source)` | Inhaber, Admins | Gibt eine angehaltene Belohnung frei oder lehnt sie ab (`reward not held`, `reward not found`). |
| `cancel_referral_v1(tenant, referral, fraud, source)` | Inhaber, Admins | Storno (`fraud` false) oder Betrug (true): Empfehlung `rejected` mit `decision`, wartende Belohnungen `rejected`, aktive ohne zählende Einlösung `revoked`, Codes aus. `{"referralId", "status", "decision", "rewards": [{"id", "recipient", "status": rejected/revoked/redeemed}]}`. Ablehnungen: `referral closed` (schon Betrug, oder Storno auf eine abgelehnte), `invalid decision` (`22023`), `referral not found` (`P0002`), Rolle `42501`. |

`source` ist `admin_ui`, `api` oder `ai`; Admin, API-Client und KI nutzen dieselben Aufrufe. Audit-Protokoll: `referral_settings.updated` (vorher/nachher, nur bei Änderung), `referral_reward.approved`, `referral_reward.rejected`, `referral.cancelled`, `referral.marked_fraud` (vorher Status und Entscheidung, nachher mit den Belohnungen).

## Datenschutzhinweis (Entwurf)

> **Freunde werben – Schutz vor Missbrauch.** Damit Empfehlungsprämien nur einmal je Person vergeben werden, speichern wir bei der Nutzung des Empfehlungsprogramms pseudonymisierte Prüfwerte (kryptografische Hashwerte, kein Klartext) Ihrer E-Mail-Adresse und Telefonnummer an der Empfehlung sowie von Gerät und Internetverbindung und vergleichen die Lieferadresse Ihrer Bestellungen mit früheren Bestellungen. Wir nutzen diese Daten ausschließlich, um Selbstempfehlungen und Mehrfachanmeldungen zu erkennen; verdächtige Fälle prüft das Restaurant von Hand. Ihre Empfehlung (einschließlich der dort gespeicherten Prüfwerte von E-Mail und Telefonnummer) wird mit Ihrem Kundenkonto gelöscht. Davon getrennt speichern wir Missbrauchssignale (Prüfwerte von Gerät und Internetverbindung) 90 Tage lang; sie werden nach 90 Tagen gelöscht, auch wenn Ihr Kundenkonto vorher gelöscht wird. Rechtsgrundlage ist unser berechtigtes Interesse an der Verhinderung von Missbrauch (Art. 6 Abs. 1 lit. f DSGVO).
