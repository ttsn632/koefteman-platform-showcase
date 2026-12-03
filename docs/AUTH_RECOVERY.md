# Passwort vergessen (Supabase Auth)

Kunden im Shop und Mitarbeitende im Admin setzen ein vergessenes Passwort selbst zurück. Niemand muss dafür mehr im Supabase-SQL-Editor arbeiten.

## So funktioniert es

1. **Link anfordern.** „Passwort vergessen?“ gibt es an drei Stellen: in der Admin-Anmeldung, beim Einloggen im Kundenkonto (`/?account=1`) und beim Einloggen im Checkout (Kunde → Kundenkonto). Im Admin steht es außerdem auf der Einladungsseite, wenn man sich dort mit einem bestehenden Konto anmeldet. Man gibt die E-Mail-Adresse ein, und die App ruft `resetPasswordForEmail` auf.
2. **Keine Auskunft über Konten.** Die Antwort ist immer dieselbe: „Wenn ein Konto mit dieser E-Mail-Adresse existiert, haben wir dir einen Link zum Zurücksetzen geschickt.“ Das gilt auch, wenn Supabase einen Fehler meldet (unbekannte Adresse, Mailversand fehlgeschlagen, Sendelimit). Nur eine fehlende Internetverbindung wird als solche angezeigt.
3. **Zurück auf denselben Host.** Der Link führt immer auf die Seite `/passwort-neu` des Hosts, auf dem der Link angefordert wurde (`window.location.origin`). Also `https://admin.koefteman.example/passwort-neu`, `https://bestellen.koefteman.de/passwort-neu`, die Domain jedes weiteren Restaurants oder `http://localhost:<port>/passwort-neu`. Im Code steht keine Tenant-Domain.
4. **Neues Passwort festlegen.** Auf `/passwort-neu` gibt man das neue Passwort zweimal ein (8 bis 72 Zeichen). Die App ruft `updateUser({ password })` auf. Danach ist man angemeldet:
   - Im **Admin** öffnet sich das Dashboard. Mitgliedschaften und Rolle kommen wie immer aus `tenant_users` und `get_tenant_access_v1`; die Wiederherstellung ändert daran nichts. Solange `/passwort-neu` offen ist, lädt der Admin keine Restaurantdaten und schlägt keinen Bestellalarm an.
   - Im **Shop** geht es mit Artikeln im Warenkorb direkt zur Kasse, sonst ins Kundenkonto.
   - „Abbrechen“ beendet die Wiederherstellungssitzung (Abmelden).
5. **Abgelaufener oder benutzter Link.** `/passwort-neu` zeigt dann „Link ungültig.“ und bietet direkt an, einen neuen Link anzufordern.

Die Logik steht in `packages/database/src/passwordRecovery.ts` und wird von beiden Apps genutzt. Die Oberflächen liegen in `apps/admin/src/PasswordRecovery.tsx` und `apps/ordering/src/PasswordRecovery.tsx`. „Passwort ändern“ im Kundenkonto (Reiter „Sicherheit“) verschickt jetzt denselben Link.

**Protokoll.** Supabase Auth schreibt jede Anforderung und jede Passwortänderung in sein Audit-Log (`auth.audit_log_entries`, Aktionen `user_recovery_requested` und `user_updated_password`; im Dashboard unter Authentication → Logs).

**Ohne Oberfläche (API, KI).** Der Ablauf ist die öffentliche Supabase-Auth-API mit dem `anon`-Key: `POST /auth/v1/recover` (mit `redirect_to`), danach `POST /auth/v1/verify` (`type: recovery`) und `PUT /auth/v1/user`. Das Zurücksetzen bleibt bewusst Sache der Kontoinhaberin oder des Kontoinhabers: Nur wer das Postfach hat, kann ein Passwort setzen. Es gibt keinen Weg, mit dem das Restaurant oder eine KI das Passwort einer anderen Person setzt.

## Einrichtung durch den Betreiber (einmalig, im Supabase-Dashboard)

Diese Einstellungen ändert der Code nicht. Ohne sie kommt keine Mail an, oder der Link führt auf die falsche Seite. Für Staging gilt dasselbe im Staging-Projekt (`docs/STAGING.md`, Schritt 1.4 deckt die Redirect URLs schon ab).

### 1. Redirect URLs für alle Hosts

Authentication → **URL Configuration** → **Redirect URLs**. Jeder Host, auf dem man sich anmeldet, braucht einen Eintrag:

```text
https://admin.koefteman.example/**
https://bestellen.koefteman.de/**
https://koefteman.de/**
https://test-admin.koefteman.example/**        (nur Staging-Projekt)
https://test-bestellen.koefteman.example/**    (nur Staging-Projekt)
http://localhost:5173/**                   (nur für lokale Entwicklung, optional)
http://localhost:5174/**                   (nur für lokale Entwicklung, optional)
```

- **Jedes neue Restaurant** mit eigener Shop-Domain bekommt hier ebenfalls einen Eintrag `https://<domain>/**`. Sonst schickt Supabase den Link auf die **Site URL**. Die App erkennt den Link dort zwar auch, aber der Kunde landet auf einem anderen Shop.
- Die **Site URL** bleibt, wie sie ist. Sie ist nur der Rückfall für Hosts, die nicht in der Liste stehen.

### 2. E-Mail-Vorlage „Reset password“ (deutsch)

Authentication → **Emails** → **Templates** → **Reset password**:

- **Subject:** `Neues Passwort festlegen`
- **Body:** Inhalt von [`supabase/templates/recovery.html`](../supabase/templates/recovery.html) einfügen.

Die Vorlage nennt kein Restaurant, weil eine Vorlage für alle Restaurants und den Admin gilt. Der Link lautet `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=recovery`. Er öffnet direkt `/passwort-neu` auf dem richtigen Host. Supabase prüft den Link erst, wenn das neue Passwort gespeichert wird. So können Virenscanner und Link-Vorschauen (z. B. Outlook Safe Links), die Links in Mails vorab öffnen, ihn nicht verbrauchen. Die Supabase-Standardvorlage (`{{ .ConfirmationURL }}`) funktioniert mit der App ebenfalls, bei solchen Scannern ist der Link dann aber oft schon „abgelaufen“, wenn der Mensch klickt.

Optional: unter Authentication → Emails die Sicherheitsbenachrichtigung „Password changed“ einschalten und auf Deutsch übersetzen. Dann erfährt man es, wenn jemand anderes das Passwort geändert hat.

### 3. Eigener SMTP-Versand über Resend

Der eingebaute Mailversand von Supabase ist nur zum Ausprobieren gedacht: Er schickt nur sehr wenige Mails pro Stunde und je nach Projekt nur an Adressen von Mitgliedern des Supabase-Teams. Kunden bekämen den Link dann nicht. Deshalb vor dem Launch:

1. In Resend einen **eigenen API-Key** anlegen: Permission „Sending access“, Domain `koefteman.de` (ist in Resend verifiziert). Name zum Beispiel `supabase-auth`, damit man ihn getrennt widerrufen kann.
2. Supabase → Authentication → **Emails** → **SMTP Settings** → „Enable custom SMTP“:

   | Feld | Wert |
   |---|---|
   | Sender email | `konto@koefteman.example` (eine Adresse auf der verifizierten Domain) |
   | Sender name | `Köfteman` |
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | der Resend-API-Key aus Schritt 1 |

3. Authentication → **Rate Limits** → „Rate limit for sending emails“: Nach dem Umstellen auf eigenes SMTP steht der Wert niedrig (30 pro Stunde). Für den Launch auf zum Beispiel 100 pro Stunde setzen. Der Wert gilt für alle Auth-Mails zusammen (Registrierung, Passwort, Einladungen über Supabase).
4. Authentication → **Providers** → Email: „Email OTP Expiration“ bestimmt, wie lange der Link gilt (Standard 3600 Sekunden). Die Vorlage nennt bewusst keine feste Dauer.

### 4. Abnahme nach der Einrichtung

1. `https://admin.koefteman.example` → „Passwort vergessen?“ → eigene Admin-Adresse → Mail „Neues Passwort festlegen“ kommt von `konto@koefteman.example`, der Link beginnt mit `https://admin.koefteman.example/passwort-neu?token_hash=`.
2. Link öffnen, neues Passwort zweimal eingeben → Dashboard mit der bisherigen Rolle. Abmelden und mit dem neuen Passwort anmelden.
3. Denselben Link noch einmal öffnen → „Link ungültig.“
4. `https://bestellen.koefteman.de/?account=1` → „Passwort vergessen?“ mit einem Testkundenkonto → Link beginnt mit `https://bestellen.koefteman.de/passwort-neu` → nach dem Speichern im Kundenkonto eingeloggt.
5. Eine Adresse ohne Konto eingeben → dieselbe Bestätigung, keine Mail.
6. In Resend → Logs erscheinen die Mails als „delivered“.

## Offene Punkte (nicht Teil dieser Änderung)

- **Cloudflare Access vor dem Admin.** Solange `admin.koefteman.example` hinter Cloudflare Access liegt, erreicht nur die Seite `/passwort-neu`, wer auch Access passiert.
- **Mehrere Restaurants: Absender und Vorlage pro Restaurant.** Supabase hat eine Vorlage und einen Absender für alle. Mails im Namen und von der Domain des jeweiligen Restaurants bräuchten einen Supabase „Send Email Hook“, der über die Plattform (Resend, Absender aus `tenant_email_settings`) verschickt.
- **Redirect URL pro neuem Restaurant automatisch eintragen.** Gehört zum automatisierten Tenant-Onboarding (Domain, DNS, E-Mail-Domain).
- **Team im Admin.** Inhaber und Admins können einem Mitglied noch keinen Link zum Zurücksetzen schicken. Das Mitglied macht es selbst über „Passwort vergessen?“.
- **MFA** für Admin-Konten.
- **Login-Schutz:** Was Supabase Auth heute bremst, die empfohlenen Werte und die offenen Punkte (Captcha, Konto-Sperre) stehen in `docs/MISSBRAUCHSSCHUTZ.md`.
