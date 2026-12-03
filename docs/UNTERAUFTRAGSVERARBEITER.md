# Unterauftragsverarbeiter der Plattform (Shop und Kundenkonten)

Für die Liste im Auftragsverarbeitungsvertrag mit den Restaurants und für deren Datenschutzerklärung. Die Plattform verarbeitet die Daten der Shop-Kunden im Auftrag des Restaurants und setzt dafür die folgenden Dienste ein. Ort und Übermittlungsgrundlage sind **vom Datenschutzberater zu bestätigen**, bevor die Liste an Restaurants geht. Die Dienste des Belege-Bereichs (Admin) stehen in `docs/BELEGE.md`, Abschnitt „Unterauftragsverarbeiter und Datenflüsse“. Dienste, die nur Daten des Restaurants selbst und keine personenbezogenen Daten verarbeiten, stehen unten getrennt.

| Dienst | Wofür | Daten | Eingeschaltet | Stand |
|---|---|---|---|---|
| Supabase | Datenbank, Anmeldung (Auth), Speicher | Kundenkonten, Bestellungen, Adressen, bestätigte Handynummer | immer | Ort und Grundlage zu bestätigen |
| Cloudflare (Workers) | Auslieferung des Shops, Ordering-Worker (Zahlungsstart, Adressvorschläge, SMS-Versand) | IP-Adresse und Anfragen beim Aufruf; Inhalte der Worker-Anfragen | immer | Cloudflare, Inc., USA; EU-US Data Privacy Framework; Grundlage zu bestätigen |
| Resend | Bestellbestätigungen, Auth-Mails (Konto bestätigen, Passwort) und Newsletter-Bestätigung (Double-Opt-in, `docs/KUNDEN_NEWSLETTER.md`) | E-Mail-Adresse, Name, Bestelldaten | immer | Ort und Grundlage zu bestätigen |
| Google Maps Platform (Places API) | Adressvorschläge an der Kasse, vom Worker aus (`docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md`) | eingegebene Adresszeichen, keine IP-Adresse des Kunden | nur mit `GOOGLE_MAPS_API_KEY` | Google Ireland Limited; Google LLC nach Data Privacy Framework zertifiziert |
| seven communications GmbH & Co. KG, Willestr. 4-6, 24103 Kiel | SMS mit dem Bestätigungscode der Handynummer (`docs/HANDYNUMMER_BESTAETIGUNG.md`) | Handynummer, SMS-Text (Code, Name des Restaurants) | nur mit `SMS_PROVIDER=seven` und `SMS_API_KEY` | Deutschland; AVV nach Art. 28 DSGVO (Vorlage <https://static.seven.io/documents/av-de-seven.pdf>) vor dem Einschalten abschließen |
| Push-Dienst des Browsers (Apple Push Notification service, Google Firebase Cloud Messaging, Mozilla Push Service, Microsoft Windows Push Notification Services) | Push-Mitteilungen der Inhaber-App „Usta“ an die Handys von Inhabern und Admins (`docs/USTA_APP.md`) | Push-Adresse des Geräts und die nach RFC 8291 verschlüsselte Nachricht (allgemeiner Titel und Kennung; der Dienst kann sie nicht lesen); **keine** Kunden- oder Bestelldaten | nur mit `USTA_PUSH_VAPID_*` und nur für Handys, auf denen die Person Push eingeschaltet hat | je nach Handy Apple, Google, Mozilla oder Microsoft (USA); Grundlage zu bestätigen |

Nicht in dieser Liste, weil sie eigene Verantwortliche sind und mit dem Kunden selbst einen Vertrag haben: Stripe und PayPal (Zahlung), Google und Apple bei „Mit Google/Apple fortfahren“ (`docs/SOCIAL_LOGIN.md`, Abschnitt 7). Ebenso Meta und TikTok, deren Werbe-Pixel der Shop nur mit Einwilligung lädt und an die der Server Käufe nur mit Einwilligung meldet, Google Ads, dessen Tag der Shop nur mit Einwilligung lädt (Kauf als Conversion aus dem Browser), und Google Analytics, das der Shop nur mit Einwilligung zur Statistik lädt (Auftragsverarbeiter des Restaurants, nicht der Plattform), jeweils wenn das Restaurant den Kanal eingeschaltet hat (`docs/WERBE_TRACKING.md`; für Meta gemeinsame Verantwortlichkeit nach Art. 26 DSGVO). Sie gehören trotzdem in die Datenschutzerklärung des Restaurants.

## Dienste ohne personenbezogene Daten (Admin)

| Dienst | Wofür | Daten | Eingeschaltet | Stand |
|---|---|---|---|---|
| OpenAI (Images API, `POST /v1/images/edits`) | KI-Bild der Menü-Banner: ein freigestelltes Produktbild für die Bildfläche, nur auf Klick eines Inhabers oder Admins (`docs/MENU_BANNER.md` „KI-Bild“) | die quadratischen Produktfotos des Menüs (aus dem Sortiment des Restaurants), ein übernommenes früheres KI-Bild als Stil-Vorbild, der feste Prompt mit Menü- und Produktnamen; **keine** Kunden-, Bestell-, Adress- oder Telefondaten, keine Preise, kein Logo, nichts aus dem Wissenskern | nur mit `BANNER_AI_PROVIDER=openai` und dem eigenen Schlüssel `OPENAI_API_KEY` des Inhabers; ausgeschaltet, bis der Inhaber beides setzt | USA; laut OpenAI (developers.openai.com/api/docs/guides/your-data, gelesen 04.11.2026) kein Training mit API-Daten ohne Opt-in, 30 Tage Aufbewahrung zur Missbrauchskontrolle, Zero Data Retention beantragbar; Vertragspartner, Ort und Grundlage zu bestätigen. Ein Produktfoto geht so an OpenAI, wie es im Sortiment liegt: Produktfotos deshalb ohne erkennbare Personen aufnehmen |

## Usta liest und schreibt E-Mails (Admin, `docs/USTA_MAIL.md`)

Die geschäftliche Post des Betriebs (info@, bestellung@, Catch-all), sobald das Routing umgestellt und der Bereich „E-Mails“ eingeschaltet ist (Standard aus). Betroffen sind Absender und Empfänger dieser Mails (Lieferanten, Gäste, Bewerber, Behörden).

| Dienst | Wofür | Daten | Eingeschaltet | Stand |
|---|---|---|---|---|
| Cloudflare (Email Routing, Workers) | Empfang der Mails, unveränderte Weiterleitung ins Postfach des Inhabers, Kopie an Usta | ganze Mail samt Anhängen beim Empfang (nicht gespeichert, außer was unten in Supabase steht) | nach Umstellen des Routings auf den Worker | Cloudflare, Inc., USA; EU-US Data Privacy Framework; Grundlage zu bestätigen |
| Supabase | Ablage | Absender, Betreff, Kategorie, Zusammenfassung, Text 30 Tage; Entwürfe und Versandprotokoll | mit dem Bereich | wie oben |
| Google (Vertex AI) bzw. Anthropic (Claude API, Rückweg) | Usta liest eine Mail (Kategorie, Zusammenfassung, Antwortentwurf) und entwirft E-Mails im Chat | Betreff und Text **pseudonymisiert**: Namen, E-Mail-Adressen, Telefonnummern und IBAN durch Platzhalter ersetzt, Links entfernt; keine Mails mit Zugangsdaten, sensiblen Briefen, Newslettern oder Spam | mit dem Bereich und Usta auf der Plattform | Vertex: EU-Region, Google als Auftragsverarbeiter; Anthropic: außerhalb der EU, DPA mit Standardvertragsklauseln (`docs/BELEGE.md`, `docs/KUECHEN_AGENT.md`); Grundlage zu bestätigen |
| Resend | Versand der E-Mails, die eine Person mit „Senden“ abschickt, mit Kopie ins Postfach des Inhabers | Absender, Empfänger, Betreff, Text, angehängte Belege | mit dem Bereich, nur auf Klick | wie oben |

## Usta liest Briefe im Chat (Admin, `docs/USTA_BELEGE.md` „Briefe und Dokumente“)

Ein Brief oder Dokument, das ein Inhaber oder Admin im Usta-Chat fotografiert, sobald der Bereich „Belege“ von Usta für den Betrieb eingeschaltet ist (Standard aus). Betroffen sind Absender und im Brief genannte Personen (Behörden, Vermieter, Lieferanten, Gäste).

| Dienst | Wofür | Daten | Eingeschaltet | Stand |
|---|---|---|---|---|
| Supabase | Ablage | das Dokument wie jeder Beleg (`docs/BELEGE.md`); Ustas Briefing (Zusammenfassung, Frist, Vorschlag, Antworttext) | mit dem Bereich | wie oben |
| Anthropic (Claude API) bzw. Google (Vertex AI) | Auslesen des Fotos (die KI der Belege, `DOCUMENT_AI_PROVIDER`) | das Foto, solange es als Beleg mit offener Art abgelegt ist; sensible nie | mit dem KI-Auslesen des Betriebs | wie in `docs/BELEGE.md` |
| Anthropic (Claude API) bzw. Google (Vertex AI) | Usta brieft den Inhaber (worum es geht, Frist, Vorschlag, Antwortentwurf) | der erkannte Text **pseudonymisiert**: Namen, E-Mail-Adressen, Telefonnummern, IBAN und Anschriften durch Platzhalter ersetzt, Links entfernt; keine als sensibel markierten oder sensibel klingenden Briefe, keine mit Zugangsdaten oder Codes, nichts im Vorführ-Modus | mit dem Bereich und Usta auf der Plattform (`AGENT_AI_PROVIDER`) | wie die Zeile zu E-Mails oben |
| Resend | eine Antwort per Mail, nur auf „Senden“ der Person (Ustas Mail, oben) | wie oben | mit dem Bereich E-Mails, nur auf Klick | wie oben |

Kommt ein Dienst dazu oder fällt einer weg, diese Liste und die Vorschläge für die Datenschutzerklärung in der jeweiligen Anleitung anpassen.
