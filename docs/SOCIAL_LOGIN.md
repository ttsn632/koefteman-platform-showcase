# Anmelden und Registrieren mit Google oder Apple (Shop-Kunden)

Kunden im Shop können sich mit „Mit Google fortfahren“ oder „Mit Apple fortfahren“ anmelden oder ein Kundenkonto anlegen. Den OAuth-Ablauf übernimmt Supabase Auth. Der Shop entscheidet nur, welche Knöpfe er zeigt, wohin Google oder Apple zurückführen und was danach wieder geöffnet wird.

Der Code ist fertig. Zum Einschalten fehlen nur die Zugangsdaten des Betreibers bei Google und Apple (Abschnitte 3 und 4) und der Schalter am Worker (Abschnitt 6). Bis dahin sieht die Produktion genau so aus wie vorher.

Nicht betroffen: die Anmeldung der Mitarbeitenden im Admin. Sie bleibt hinter Cloudflare Access und bekommt keine Google- oder Apple-Knöpfe.

## 1. So funktioniert es für Kunden

**Wo die Knöpfe stehen.** Über dem E-Mail-Formular, jeweils mit dem Hinweis, welche Daten wir bekommen, und einem Link zur Datenschutzerklärung:

- im Kundenkonto (`/?account=1`), beim Einloggen und beim Registrieren,
- im Checkout unter „Kunde → Kundenkonto“ (Einloggen und Konto erstellen),
- im Checkout, der aus dem Kundenkonto heraus geöffnet wird.

**Zurück an dieselbe Stelle.** Nach Google oder Apple landet der Kunde wieder dort, wo er angefangen hat, auf der Domain des Restaurants:

| Start | Rückkehr-URL | Danach |
|---|---|---|
| Kundenkonto | `https://<shop-domain>/?account=1&auth_return=account` | Kundenkonto, eingeloggt |
| Checkout im Shop | `https://<shop-domain>/?auth_return=checkout` | Checkout mit demselben Warenkorb, „Kundenkonto aktiv“ |
| Checkout aus dem Kundenkonto | `https://<shop-domain>/?account=1&auth_return=checkout` | dieser Checkout, eingeloggt |

Danach räumt der Shop die Adresszeile auf (`?account=1` bleibt). Bricht der Kunde bei Google oder Apple ab, öffnet sich dieselbe Stelle mit dem Login und dem Hinweis „Die Anmeldung wurde abgebrochen oder hat nicht geklappt. …“.

**Kundenkonto.** Nach der Rückkehr legt `ensure_customer_account` wie bei E-Mail-Konten das Kundenkonto beim Restaurant an oder findet es:

- Name und E-Mail kommen von Google bzw. Apple. Google liefert `name`/`full_name`, Apple höchstens `full_name` und nur bei der allerersten Anmeldung. Der Name wird einmal übernommen, wenn das Kundenkonto angelegt wird. Danach gilt, was der Kunde unter Mein Konto → Daten speichert; auch ein gelöschter Name oder eine gelöschte Telefonnummer bleibt gelöscht.
- Telefonnummer: Google und Apple liefern keine. Der Checkout fragt sie wie bisher ab („Bitte ergänze die fehlenden Kontaktdaten …“) und speichert sie im Konto.
- **Gleiche bestätigte E-Mail = dasselbe Konto.** Hat jemand schon ein E-Mail/Passwort-Konto mit derselben Adresse und meldet sich dann mit Google oder Apple an (die Adresse ist dort bestätigt), hängt Supabase Auth die neue Anmeldemethode an denselben Auth-Benutzer. Damit bleibt es dasselbe Kundenkonto mit denselben Bestellungen, Adressen, Namen und derselben Telefonnummer. Danach funktionieren beide Wege, Passwort und Google/Apple.
- War das E-Mail/Passwort-Konto noch **nicht bestätigt**, übernimmt die bestätigte Google/Apple-Anmeldung das Konto. Supabase entfernt dabei das unbestätigte Passwort (Schutz gegen Konto-Übernahme durch Vorab-Registrierung). Wer das Passwort später wieder nutzen will, setzt es über „Passwort vergessen?“.
- **Apple „E-Mail-Adresse verbergen“:** Das Konto bekommt die Weiterleitungsadresse `…@privaterelay.appleid.com`. Bestellbestätigungen erreichen den Kunden darüber, wenn der Absender bei Apple registriert ist (Abschnitt 4.5). Diese Adresse ist eine andere als eine echte Adresse des Kunden. Ein vorhandenes E-Mail-Konto wird deshalb **nicht** verknüpft, es entsteht ein zweites Kundenkonto. Das ist so gewollt: Wir können nicht wissen, dass beide derselben Person gehören.
- **Gastbestellungen** mit derselben E-Mail-Adresse werden weiterhin nicht automatisch übernommen (DEV-004 F-02, `docs/security/DEV-004-TENANT-ISOLATION.md`).
- Jedes Restaurant hat sein eigenes Kundenkonto. Wer sich mit demselben Google-Konto in einem zweiten Shop anmeldet, bekommt dort ein eigenes Kundenkonto.

## 2. Wann die Knöpfe erscheinen

Ein Knopf erscheint nur, wenn **alle drei** Bedingungen erfüllt sind:

1. **Schalter am Worker:** `AUTH_OAUTH_PROVIDERS` nennt den Anbieter, z. B. `google,apple` oder nur `google` (Abschnitt 6). `/api/storefront` (Startdaten des Shops, `docs/SHOP_LADEZEIT.md`) und `/api/config` geben die Liste als `authProviders` an den Shop. Ohne den Schalter fragt der Shop nicht einmal bei Supabase nach.
2. **Supabase:** Der Anbieter ist im Supabase-Projekt eingeschaltet (`GET /auth/v1/settings` meldet `external.google` bzw. `external.apple` = `true`). Das ist erst möglich, wenn die Zugangsdaten eingetragen sind. Ist der Anbieter dort aus oder ist Supabase nicht erreichbar, bleibt der Knopf weg. So führt nie ein Knopf ins Leere.
3. **Richtige Domain:** Die Seite läuft per `https` auf genau der Domain aus `tenants.domain` des Restaurants (ohne Port). Nur dorthin darf Google oder Apple zurückführen. Läuft der Shop auf einem anderen Host, bleiben die Knöpfe weg, und die Browser-Konsole zeigt „Anmeldung mit Google/Apple ausgeblendet: …“. Ausnahme: `http://localhost` für die lokale Entwicklung.

Supabase prüft die Rückkehr-URL zusätzlich gegen seine Liste der Redirect URLs (Abschnitt 5). Eine fremde URL ersetzt Supabase durch die Site URL.

**Prüfen, dass `tenants.domain` stimmt** (SQL-Editor, nur lesen):

```sql
select slug, domain from public.tenants where is_active;
```

Für Köfteman muss `domain` = `koefteman.de` sein, die Domain, auf der der Shop läuft (`bestellen.koefteman.de` leitet dorthin weiter, siehe `docs/CLOUDFLARE_DEPLOYMENT.md`). Steht dort etwas anderes, erscheinen die Knöpfe nicht.

## 3. Google einrichten

Du brauchst ein Google-Konto für die Plattform, am besten nicht dein privates.

### 3.1 Projekt und Zustimmungsbildschirm

1. <https://console.cloud.google.com> → oben **Projekt auswählen → Neues Projekt**, Name z. B. `koefteman-login`.
2. Menü → **Google Auth Platform** (früher „OAuth-Zustimmungsbildschirm“) → **Get started / Jetzt starten**:
   - **App-Name:** der Name, den Kunden auf dem Google-Bildschirm sehen, z. B. `Köfteman`.
   - **Nutzersupport-E-Mail:** eine Adresse der Plattform.
   - **Zielgruppe:** **Extern**.
   - **Kontaktdaten:** deine Adresse.
3. **Branding:** Startseite `https://koefteman.de`, Datenschutzerklärung `https://koefteman.de/datenschutz`, Nutzungsbedingungen `https://koefteman.de/agb`. Unter **Autorisierte Domains** `koefteman.de` und `supabase.co` eintragen. Ein Logo ist optional. Mit Logo prüft Google das Branding, das dauert einige Tage.
4. **Datenzugriff:** nur `openid`, `…/auth/userinfo.email` und `…/auth/userinfo.profile`. Mehr braucht der Shop nicht, und für diese Bereiche verlangt Google keine Sicherheitsprüfung.
5. **Zielgruppe → App veröffentlichen** („In Produktion“). Im Status „Testen“ können sich nur eingetragene Testnutzer anmelden.

### 3.2 OAuth-Client

1. **Google Auth Platform → Clients → Client erstellen**, Typ **Webanwendung**, Name z. B. `Supabase Produktion`.
2. **Autorisierte JavaScript-Quellen:** `https://koefteman.de` (und jede weitere Shop-Domain).
3. **Autorisierte Weiterleitungs-URIs:** die **Callback URL** aus Supabase (Authentication → Sign In / Providers → Google), also `https://<project-ref>.supabase.co/auth/v1/callback`. Nutzt das Projekt eine eigene Supabase-Domain, stattdessen deren Callback URL.
4. **Erstellen**, dann **Client-ID** und **Clientschlüssel** kopieren. Den Schlüssel nur im Passwort-Manager aufbewahren.

### 3.3 In Supabase eintragen

Supabase → **Authentication → Sign In / Providers → Google**:

- **Enable Sign in with Google:** an.
- **Client IDs:** die Client-ID aus 3.2.
- **Client Secret (for OAuth):** der Clientschlüssel aus 3.2.
- **Skip nonce checks:** aus lassen.
- **Allow users without an email:** aus lassen.
- **Save.**

Für Staging (`docs/STAGING.md`) dasselbe im Staging-Projekt mit einem eigenen Client (`Supabase Staging`, Weiterleitungs-URI des Staging-Projekts, JavaScript-Quelle `https://test-bestellen.koefteman.example`).

## 4. Apple einrichten

Du brauchst eine Mitgliedschaft im **Apple Developer Program** (99 USD pro Jahr) mit Zugriff als Account Holder oder Admin. Alles Folgende unter <https://developer.apple.com/account> → **Certificates, Identifiers & Profiles**. Notiere dir die **Team ID** (oben rechts bzw. unter Membership details).

### 4.1 App ID

1. **Identifiers → +** → **App IDs** → **App** → Continue.
2. Description `Köfteman Shop`, Bundle ID (explicit) z. B. `de.koefteman.shop`.
3. Unter Capabilities **Sign In with Apple** anhaken → Continue → Register.

Die App ID ist die „primäre App ID“, an der die Web-Anmeldung hängt. Eine echte iOS-App braucht es dafür nicht.

### 4.2 Services ID (die Web-Anmeldung)

1. **Identifiers → +** → **Services IDs** → Continue.
2. **Description:** Diesen Namen zeigt Apple dem Kunden („… mit deiner Apple-ID bei **Köfteman** anmelden“), also z. B. `Köfteman`.
3. **Identifier:** z. B. `de.koefteman.shop.web`. Das ist später die **Client ID** in Supabase.
4. Register, dann die Services ID öffnen → **Sign In with Apple** anhaken → **Configure**:
   - **Primary App ID:** die App ID aus 4.1.
   - **Domains and Subdomains:** `<project-ref>.supabase.co` (bei eigener Supabase-Domain diese).
   - **Return URLs:** `https://<project-ref>.supabase.co/auth/v1/callback`, dieselbe Callback URL wie bei Google.
   - Next → Done → Continue → **Save**.

**Domain-Bestätigung:** Für die Rückkehr-Domain der Web-Anmeldung verlangt Apple derzeit keine Bestätigungsdatei. Zeigt das Portal bei einer Domain trotzdem **Download/Verify**, muss die Datei unter `https://<domain>/.well-known/apple-developer-domain-association.txt` erreichbar sein. Für die Supabase-Domain geht das nicht, dann bei Apple bzw. Supabase nachfragen. Wichtig ist die Bestätigung der **Absender-Domain** für die Weiterleitungsadressen (4.5).

### 4.3 Schlüssel

1. **Keys → +**, Name z. B. `Koefteman Sign in with Apple`.
2. **Sign in with Apple** anhaken → **Configure** → Primary App ID aus 4.1 → Save → Continue → **Register**.
3. **Download:** die Datei `AuthKey_<KeyID>.p8`. Apple bietet sie **nur einmal** an. Im Passwort-Manager ablegen, nie ins Repo.
4. Die **Key ID** notieren.

### 4.4 In Supabase eintragen

Supabase → **Authentication → Sign In / Providers → Apple**:

- **Enable Sign in with Apple:** an.
- **Client IDs:** die Services ID aus 4.2 (z. B. `de.koefteman.shop.web`). Kommt später eine iOS-App dazu, wird deren Bundle ID mit Komma angehängt.
- **Secret Key (for OAuth):** Apple will hier kein festes Passwort, sondern ein signiertes JWT aus Team ID, Key ID, Services ID und der `.p8`-Datei. Supabase verlinkt neben dem Feld bzw. in der Anleitung „Login with Apple“ einen Generator dafür. Den erzeugten Wert einfügen.
- **Save.**

> **Erneuern alle 6 Monate.** Apple lässt das JWT höchstens 6 Monate gelten. Danach scheitert jede Apple-Anmeldung (der Kunde sieht „Die Anmeldung wurde abgebrochen oder hat nicht geklappt“, E-Mail-Login und Google gehen weiter). Lege dir beim Eintragen eine Erinnerung für 5 Monate später an und erzeuge dann mit derselben `.p8`-Datei ein neues JWT.

### 4.5 Weiterleitungsadressen (Apple „E-Mail-Adresse verbergen“)

Apple leitet Mails an `…@privaterelay.appleid.com` nur von registrierten Absendern weiter. Ohne diesen Schritt kommen Bestellbestätigungen und Passwort-Mails bei diesen Kunden nicht an.

1. **Services → Sign in with Apple for Email Communication → Configure**.
2. Unter **Email Sources** die Domains `koefteman.de` und `send.koefteman.example` eintragen und die Absenderadressen, die der Shop nutzt: `bestellung@koefteman.example` (Bestell-, Einladungs- und Newsletter-Mails, `tenant_email_settings`) und `konto@koefteman.example` (Supabase-Auth-Mails, `docs/AUTH_RECOVERY.md`).
3. Apple prüft die Domain über **SPF**. Resend verschickt mit dem Return-Path `send.koefteman.example`; dort liegt der SPF-Eintrag von Resend. Der SPF-Eintrag von `koefteman.de` selbst erlaubt nur Cloudflare Email Routing; DKIM (`resend._domainkey.koefteman.de`) signiert für `koefteman.de`. Die Domains müssen danach in der Liste als bestätigt erscheinen.
4. Jedes weitere Restaurant mit eigener Absender-Domain kommt hier ebenfalls dazu.

## 5. Supabase: Redirect URLs

Authentication → **URL Configuration → Redirect URLs**: Jede Shop-Domain braucht `https://<domain>/**`. Für Köfteman steht `https://koefteman.de/**` schon da (aus `docs/AUTH_RECOVERY.md`, Abschnitt 1). Der Eintrag deckt auch die Rückkehr-URLs mit `?account=1&auth_return=…` ab. Fehlt die Domain, schickt Supabase den Kunden nach der Anmeldung auf die Site URL, also in einen anderen Shop.

Die Site URL bleibt, wie sie ist.

## 6. Einschalten und Ausschalten

**Einschalten**, wenn Abschnitt 3 bzw. 4 erledigt ist und die Datenschutzerklärung den Abschnitt aus 7 enthält:

Den Worker-Schalter als **Secret** setzen (eine Klartext-Variable im Dashboard würde beim nächsten `wrangler deploy` gelöscht, siehe `docs/STAGING.md`):

```sh
npx wrangler secret put AUTH_OAUTH_PROVIDERS --config apps/ordering/wrangler.jsonc --env=""
# Eingabe: google,apple   (oder nur google bzw. nur apple)
```

Oder im Dashboard: Worker `koefteman-ordering` → Settings → Variables and Secrets → Add → Typ **Secret**, Name `AUTH_OAUTH_PROVIDERS`, Wert `google,apple`. Ein Secret zu setzen erzeugt sofort ein neues Deployment der aktiven Version (`docs/CLOUDFLARE_DEPLOYMENT.md`). Die Knöpfe erscheinen beim nächsten Laden der Seite.

Staging: dasselbe mit `--env staging` am Worker `koefteman-ordering-staging`, mit den Staging-Zugangsdaten im Staging-Projekt.

**Ausschalten:** Secret löschen oder einen Anbieter aus der Liste nehmen. Alternativ den Anbieter in Supabase ausschalten, dann verschwindet der Knopf ebenfalls. Bestehende Kundenkonten bleiben erhalten. Wer sich nur mit Google oder Apple angemeldet hat, kommt danach über „Passwort vergessen?“ mit derselben E-Mail-Adresse in sein Konto (bei Apple-Weiterleitungsadressen nur, wenn 4.5 eingerichtet ist).

Das gilt auch, wenn `VITE_SUPABASE_URL` und `VITE_SUPABASE_ANON_KEY` als Build-Variable in den Shop eingebaut sind: Der Shop nimmt den Schalter dann aus der Antwort von `/api/storefront` oder, ohne sie, fragt ihn parallel zum ersten Anzeigen bei `/api/config` ab. Antwortet `/api/config` langsam oder gar nicht, lädt der Shop trotzdem sofort, nur die Knöpfe fehlen.

Lokal (Entwicklung mit `VITE_SUPABASE_URL` in `.env.local` und `vite dev`, also ohne Worker) steuert `VITE_AUTH_OAUTH_PROVIDERS` dasselbe, weil dann kein Worker auf `/api/config` antwortet.

Das Ein- und Ausschalten ist eine Plattform-Einstellung des Betreibers, keine Aufgabe des Restaurants: Die Zugangsdaten gehören zum Supabase-Projekt und gelten für alle Restaurants. Ein Schalter pro Restaurant im Admin ist ein offener Punkt (Abschnitt 10).

## 7. Datenschutzerklärung

Die Datenschutzerklärung ist ein Rechtstext des Restaurants (`docs/LEGAL_TEXTS.md`). **Vor dem Einschalten** muss sie einen Abschnitt zur Anmeldung mit Google und Apple enthalten. Wer IT-Recht Kanzlei nutzt, ergänzt dort im Mandantenportal die Bausteine für „Single-Sign-On / Anmeldung mit Google“ und „Anmeldung mit Apple“, sonst den folgenden Vorschlag einfügen (Admin → Rechtstexte). Der Vorschlag ist keine Rechtsberatung. Lass ihn im Zweifel von der Kanzlei prüfen.

> **Anmeldung mit Google oder Apple**
>
> Du kannst dein Kundenkonto statt mit E-Mail-Adresse und Passwort auch über dein Google- oder Apple-Konto anlegen und nutzen („Mit Google fortfahren“, „Mit Apple fortfahren“). Dazu wirst du zu Google bzw. Apple weitergeleitet und meldest dich dort an. Dein Passwort bei Google oder Apple erfahren wir nicht.
>
> Nach deiner Zustimmung übermittelt uns der Anbieter deinen Namen, deine E-Mail-Adresse und eine Kennung deines Kontos. Bei Apple kannst du wählen, deine E-Mail-Adresse zu verbergen; wir erhalten dann eine von Apple erzeugte Weiterleitungsadresse. Apple übermittelt den Namen nur bei der ersten Anmeldung. Wir verwenden diese Daten, um dein Kundenkonto anzulegen, dich anzumelden und dir Bestellbestätigungen zu senden. Hast du bei uns bereits ein Kundenkonto mit derselben, von Google bzw. Apple bestätigten E-Mail-Adresse, verknüpfen wir die Anmeldung mit diesem Konto.
>
> Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO (Anlegen und Nutzen des Kundenkontos auf deinen Wunsch). Die Nutzung ist freiwillig; du kannst dich jederzeit stattdessen mit E-Mail-Adresse und Passwort registrieren oder als Gast bestellen. Wir speichern die Daten, solange dein Kundenkonto besteht.
>
> Anbieter sind die Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, Irland, und die Apple Distribution International Ltd., Hollyhill Industrial Estate, Hollyhill, Cork, Irland. Dabei kann es zu einer Übermittlung an die Google LLC bzw. Apple Inc. in den USA kommen. Beide Unternehmen sind nach dem EU-US Data Privacy Framework zertifiziert (Angemessenheitsbeschluss der EU-Kommission, Art. 45 DSGVO). Was Google und Apple bei der Anmeldung selbst verarbeiten, erklären sie unter <https://policies.google.com/privacy> und <https://www.apple.com/legal/privacy/de-ww/>.

Vor dem Einfügen prüfen, ob die Zertifizierungen noch bestehen: <https://www.dataprivacyframework.gov/list>.

Die Seite „Cookies“ im Shop (`/cookies`) braucht keinen neuen Eintrag: Der Shop speichert für Google und Apple nichts zusätzlich, die Sitzung steht wie beim E-Mail-Login in `sb-…-auth-token`. Der Text dort nennt die Weiterleitung zu Google und Apple bereits.

## 8. Abnahme nach der Einrichtung

Zuerst in Staging, dann in Produktion:

1. Shop öffnen → Konto-Symbol → „Mit Google fortfahren“ und „Mit Apple fortfahren“ erscheinen. Ohne `AUTH_OAUTH_PROVIDERS` oder mit dem Anbieter in Supabase aus: kein Knopf.
2. **Google, neues Konto:** anmelden → zurück im Kundenkonto, „Hallo <Vorname>.“, E-Mail-Adresse von Google. Supabase → Table Editor → `customers`: eine neue Zeile mit Name und E-Mail von Google.
3. **Google, bestehendes Konto:** mit einer Adresse, die schon ein E-Mail/Passwort-Konto hat → dasselbe Konto mit den bisherigen Bestellungen und Adressen. Supabase → Authentication → Users: ein Benutzer, unter Providers `email` und `google`.
4. **Apple mit „E-Mail-Adresse verbergen“:** neues Konto mit `…@privaterelay.appleid.com`. Eine Testbestellung aufgeben → die Bestätigung kommt im echten Postfach an (4.5).
5. **Checkout:** Warenkorb füllen → Zur Kasse → Kunde → Kundenkonto → „Mit Google fortfahren“ → zurück im Checkout mit demselben Warenkorb und „Kundenkonto aktiv“. Telefonnummer ergänzen, bestellen.
6. **Abbrechen:** bei Google auf „Abbrechen“ → zurück im Checkout bzw. Kundenkonto mit dem Hinweis „Die Anmeldung wurde abgebrochen …“.
7. Admin-Anmeldung prüfen: unverändert, keine Google/Apple-Knöpfe.

## 9. Technik und Tests

- `apps/ordering/src/socialSignIn.ts`: Schalter lesen, mit `/auth/v1/settings` abgleichen, Rückkehr-URL bauen und gegen `tenants.domain` prüfen, Rückkehr erkennen, Adresszeile aufräumen.
- `apps/ordering/src/shopConfig.ts`: Supabase-URL, Schlüssel und Schalter beim Start; ohne die Startdaten (`storefront.ts`) liefert den Schalter `/api/config`, auch wenn URL und Schlüssel eingebaut sind.
- `apps/ordering/src/SocialLogin.tsx`: die Knöpfe; `main.tsx` lädt die Anbieter, reicht sie per Context weiter und öffnet nach der Rückkehr Kundenkonto oder Checkout.
- `apps/ordering/src/worker.ts`: `/api/config` und `/api/storefront` geben `authProviders` aus `AUTH_OAUTH_PROVIDERS` (nur `google`, `apple`).
- `supabase/migrations/202610200601_social_login_customer_profile.sql`: `ensure_customer_account` liest den Namen beim Anlegen auch aus `full_name`; ein bestehendes Kundenkonto bleibt unverändert. Verknüpft wird weiter nur über `auth_user_id`, nie über die E-Mail.
- Tests: `apps/ordering/tests/social-login.test.mjs` (Schalter, auch bei eingebauter Supabase-URL, Supabase-Abgleich, Domain-Prüfung, Rückkehr, Knöpfe in Kundenkonto und Checkout) und `supabase/tests/social_login/run.sh` (Google-, Apple- und Weiterleitungskonten, Verknüpfung mit bestehendem Konto, Gastkonten, Restaurant-Trennung, gesperrtes Restaurant).
- Ende-zu-Ende geprüft gegen echtes Supabase Auth (GoTrue v2.197) mit lokaler Datenbank: Knöpfe je nach Supabase-Einstellung und Worker-Schalter, Weiterleitung zu Google mit der geprüften Rückkehr-URL, Rückkehr in Kundenkonto und beide Checkouts, Verknüpfung mit einem bestehenden Passwort-Konto (ein Benutzer mit `email` und dem OAuth-Anbieter, dasselbe Kundenkonto), neues Konto mit Weiterleitungsadresse, Abbruch, fremde Hosts ohne Knöpfe, fremde Rückkehr-URL von Supabase verworfen. Den echten Google- und Apple-Bildschirm testet erst die Abnahme in Abschnitt 8.

## 10. Offene Punkte (nicht Teil dieser Änderung)

- **Name auf dem Google- und Apple-Bildschirm für mehrere Restaurants.** Ein Supabase-Projekt hat einen Google-Client und eine Services ID. Google und Apple zeigen deshalb für jedes Restaurant den dort eingetragenen Namen (z. B. „Köfteman“). Für weitere Restaurants entweder einen neutralen Plattformnamen wählen oder später pro Restaurant eigene Clients über einen eigenen Auth-Host lösen.
- **Eigene Supabase-Domain** (z. B. `auth.koefteman.example`, kostenpflichtiges Add-on): Google zeigt dann „weiter zu koefteman.de“ statt der Supabase-Adresse. Bei einem Wechsel ändern sich die Callback URL bei Google und Apple und die Domain der Services ID.
- **Schalter pro Restaurant** im Admin (und für die KI-Schnittstelle), falls ein Restaurant Google oder Apple nicht anbieten will.
- **Apple-JWT automatisch erneuern** statt Erinnerung (Abschnitt 4.4).
- **Domainwechsel:** Wechselt die Shop-Domain, kommen zu den Stellen aus `docs/CLOUDFLARE_DEPLOYMENT.md` die JavaScript-Quelle bei Google (3.2), die Redirect URL in Supabase (5) und `tenants.domain` dazu.
