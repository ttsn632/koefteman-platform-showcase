# Plattform-Konsole (Superadmin, Stufe 1 – Ship A bis D)

Stand: 01.11.2026. Superadmin ist nur der Inhaber der Plattform: plattformweit, eigener Zugang, starke Anmeldung. Entscheidung des Inhabers: **starke Anmeldung = TOTP jetzt (Supabase MFA), Passkey später**; der Superadmin bekommt **nur die Plattform-Konsole**, Zugang zu einem Betrieb nur über eine normale Mitgliedschaft (kein Umgehen der Mandantendaten).

Migrationen: `supabase/migrations/202611012341_platform_console.sql` (Ship A), `supabase/migrations/202611020101_tenant_agents.sql` und `supabase/migrations/202611020111_platform_create_tenant.sql` (Ship B), Shop-Design: `202611021201_shop_theme.sql`, „Was fehlt“: `supabase/migrations/202611021501_platform_tenant_readiness.sql` (Ship D). Code: `apps/admin/src/PlatformConsole.tsx`, `apps/admin/src/PlatformShell.tsx`, `apps/admin/src/platformModel.ts`, Worker-Endpunkte `/api/platform/tenants` und `/api/platform/tenants/invitation` in `apps/admin/src/worker.ts`. Tests: `supabase/tests/platform_console/run.sh`, `supabase/tests/platform_create_tenant/run.sh` und `supabase/tests/platform_tenant_readiness/run.sh` (Docker, ohne Netzwerk), `apps/admin/tests/platform-console.test.mjs`, `apps/admin/tests/platform-create-tenant.test.mjs`, `apps/admin/tests/platform-readiness.test.mjs`.

## Was gebaut ist und was nicht

| Teil | Stand |
|---|---|
| Tabelle `platform_admins(user_id)`, nur per SQL-Editor oder Service-Rolle befüllbar, Hinzufügen/Entfernen auditiert | gebaut |
| `is_platform_admin()` = Eintrag **und** Sitzung auf `aal2` (zweiter Faktor bestätigt) | gebaut |
| Zwei-Faktor-Anmeldung (TOTP) einrichten und abfragen im Admin, bevor die Konsole öffnet | gebaut |
| Eigener Bereich im Admin unter `/plattform` mit eigener Seitenleiste: „Betriebe“ (Name, Slug, Domain, aktiv) und „Systemzustand“ (`ops_platform_health_v1`, lesend); ohne Betrieb, ohne Betriebsauswahl | gebaut |
| „Usta-Testküche“: Kandidaten aus dem Betrieb (bereinigte fehlgeschlagene Usta-Antworten) prüfen, als Testfall exportieren, verwerfen; Sammeln je Betrieb an/aus (docs/USTA_TESTKUECHE.md, Migration 202611031701) | gebaut |
| Jeder Konsolen-Aufruf in `platform_audit_events` (Quelle `admin_ui`) | gebaut |
| Shop-Design pro Betrieb (Spalte „Shop-Design“ unter Betriebe, Ship C, docs/SHOP_DESIGN.md) | gebaut |
| Betrieb anlegen mit einem Klick, inklusive Usta und Worker (aus) und Freigaben für den Superagenten (Ship B) | gebaut |
| „Was fehlt“-Checkliste je Betrieb, nur lesend (Ship D) | gebaut |
| Zugriff auf Bestellungen, Kunden oder Einstellungen fremder Betriebe, Impersonation, Superagent-Laufzeit | **bewusst nicht** |
| Passkey | später |

## Regeln

- **Wer Plattform-Admin ist**, steht nur in `platform_admins`. Es gibt keine Oberfläche und keine RPC, die jemanden hinzufügt; angemeldete Benutzer können die Tabelle weder lesen noch schreiben. Jedes Hinzufügen und Entfernen schreibt `platform_admin.added` / `platform_admin.removed` in `platform_audit_events` (Quelle `sql` im SQL-Editor, `api` über die Service-Rolle).
- **Nur mit zweitem Faktor.** `is_platform_admin()` ist nur wahr, wenn die Sitzung den TOTP-Faktor bestätigt hat (`auth.jwt()->>'aal' = 'aal2'`). Mit Passwort allein (`aal1`) ist ein Plattform-Admin ein normaler Benutzer: Die Konsolen-RPCs antworten `42501`.
- **Kein Bypass.** Die Konsole liest nur Plattformdaten und schreibt nur das Shop-Design eines Betriebs (Ausnahme beim Anlegen: das kopierte Sortiment eines Quellbetriebs, nur was sein Shop ohnehin zeigt – aktive bzw. verfügbare Einträge, ohne SKU/EAN, ohne Kosten, ohne Fotos und Videos): die Liste der Betriebe, die Zähler aus `ops_platform_health_v1` (keine Namen, E-Mails, Telefonnummern oder Adressen von Kunden) und je Betrieb den Stand der „Was fehlt“-Checkliste (nur erledigt/offen und Statuswörter, keine Werte außer der eingetragenen Domain). Mandanten-RLS bleibt unverändert; Bestellungen, Kunden und Einstellungen eines Betriebs sieht der Plattform-Admin nur, wenn er dort Mitglied ist (wie jeder andere).
- **Protokoll.** Jeder Aufruf der Konsole schreibt eine Zeile in `platform_audit_events` (`platform.tenants_listed`, `platform.health_read`, `platform.tenant_shop_theme_set`, `platform.tenant_readiness_read`) mit der Benutzer-ID als `actor` und der Quelle `admin_ui`; die Quelle wählt nicht der Aufrufer. Abgelehnte Aufrufe hinterlassen keine Zeile.

## Schnittstellen

Alle für angemeldete Benutzer (`authenticated`), nie für `anon`.

| Funktion | Antwort |
|---|---|
| `is_platform_admin()` | `true` nur für einen Eintrag in `platform_admins` mit Sitzung auf `aal2` |
| `platform_admin_status_v1()` | `{"listed", "aal", "active"}` – nur der eigene Zustand; der Admin öffnet damit den Bereich `/plattform`, zeigt im Benutzermenü „Plattform-Konsole“ und den Schritt zum zweiten Faktor |
| `platform_tenants_v1()` | `[{"id","name","slug","domain","isActive","createdAt","shopTheme"}]`, nach Name; auditiert |
| `platform_set_tenant_shop_theme_v1(p_tenant_id, p_theme)` | `{"id","shopTheme"}`; setzt das Shop-Design (`papier`, `mint`), auditiert mit vorher/nachher (`platform.tenant_shop_theme_set`), docs/SHOP_DESIGN.md |
| `platform_health_v1()` | Ergebnis von `ops_platform_health_v1()` (`generatedAt`, `thresholds`, `jobs`, `tenants` mit offenen Punkten); auditiert |
| `platform_tenant_readiness_v1(tenant)` | `{"tenantId","name","isActive","done","total","items"}` – „Was fehlt“ eines Betriebs (siehe unten); nur lesend; unbekannter Betrieb `P0002`; auditiert |
| `platform_tenant_usta_areas_v1(tenant)` | `{"tenantId","ustaOn","areas":[{"area","label","enabled","roles":[{"role","access"}]}]}` – die Usta-Bereiche eines Betriebs (docs/USTA_BEREICHE.md), nur lesend, unter „Was fehlt“ als Zeile „Usta-Bereiche“; Schalten nur per SQL; auditiert (`platform.tenant_usta_areas_read`) |

Nur Service-Rolle (über den admin Worker, nach dem Gate unter dem JWT des Aufrufers):

| Funktion | Antwort |
|---|---|
| `platform_create_tenant_v1(actor, tenant_id, name, slug, domain, locale, owner_email, copy_from, logo_path, design_preset)` | `{"tenant", "copied", "locale", "invitation"}`; `design_preset` ist `papier` (Vorgabe) oder `mint`; Ablehnungen mit Hinweis (`slug_taken`, `domain_taken`, `invalid_logo`, `invalid_preset`, …) |
| `platform_resend_owner_invitation_v1(actor, tenant_id)` | neue Einladung an den Inhaber, solange es keinen gibt (`owner_exists`, `invitation_cooldown`) |

Jeder Aufruf schreibt eine Zeile in `platform_audit_events` mit Quelle `admin_ui`; die Quelle wählt nicht der Aufrufer.

## Betrieb anlegen (Ship B)

Plattform-Konsole (`/plattform`) → Betriebe → **Betrieb anlegen**. Formular: Name, Slug, Domain (optional), Sprache, Logo (optional), Design (Shop-Design aus Ship C: „Papier“ (Vorgabe) oder „Mint“, wird in derselben Transaktion gesetzt und auditiert; danach in der Spalte „Shop-Design“ änderbar), E-Mail des Inhabers, optional „Sortiment kopieren von …“. Ein Klick legt in **einer Transaktion** an (`platform_create_tenant_v1`): Entweder ist alles da oder nichts.

| Was | Startwert |
|---|---|
| Betrieb | aktiv; ohne Domain nicht live |
| Öffnungszeiten | an allen sieben Tagen geschlossen |
| Lieferung | aus |
| Zahlungsanbieter | Stripe und PayPal „nicht verbunden“ |
| E-Mail-Einstellungen | leer (keine eigene Absenderdomain) |
| Rechtstexte | Anbieter `none`: Der Shop nimmt keine Bestellungen an, bis der Betrieb IT-Recht Kanzlei verbindet oder eigene Texte einträgt. Es werden **keine** Rechtstexte erzeugt oder kopiert. |
| KI-Budget | 30 € im Monat (`tenant_ai_budgets`) |
| Usta und Worker | angelegt, alle **aus** (siehe unten) |
| Inhaber | Einladung als Inhaber an die angegebene Adresse, in der gewählten Sprache; der Link gilt 7 Tage |
| Logo | wird vorher in den Ordner des neuen Betriebs in `tenant-logos` geladen und in derselben Transaktion gesetzt; lehnt die Datenbank das Anlegen ab, löscht der Worker die Datei wieder; kommt keine Antwort, bleibt die Datei und der Worker meldet 503 (Ausgang unklar, erst die Liste prüfen) |

**Sortiment kopieren:** Nur was der Shop des Quellbetriebs zeigt: aktive Kategorien (deren Oberkategorien ebenfalls kopiert werden), verfügbare Produkte (ohne Kategorie oder in einer kopierten), aktive Produktoptionen, aktive Optionsgruppen mit ihren aktiven Einträgen und Produkt-Zuordnungen und Menüs (Preisregel) der kopierten Produkte – mit neuen IDs, alle Verweise zeigen auf kopierte Einträge im neuen Betrieb. Der Quellbetrieb steht nur im Plattform-Audit (`copiedFrom`), nicht im Audit des neuen Betriebs. **Nicht** kopiert: inaktive bzw. nicht verfügbare Einträge, SKU und EAN, Fotos und Videos (keine Dateien, keine Medienzeilen, kein Menü-Banner), Einkaufs-, Waren- und Verpackungskosten (interne Zahlen des Quellbetriebs), Allergene und Zusatzstoffe (Angabe des neuen Betriebs; bis dahin sind seine Artikel nicht bestellbar), Bestand, Bestellungen, Kunden, Aktionen, Treue, Upselling, Integrationen und Rechtstexte.

**Ablauf und Gate:** Der Admin schickt das Formular an den Worker (`POST /api/platform/tenants`). Der Worker prüft unter dem JWT des Aufrufers `platform_admin_status_v1` (Eintrag in `platform_admins` **und** Sitzung auf `aal2`) und ruft dann die Service-Role-RPC mit dessen Benutzer-ID auf; die RPC prüft `platform_admins` noch einmal. Das Token der Einladung bekommt nur der Worker: Er verschickt die Mail **nach** dem Commit und gibt das Token nie zurück. Scheitert nur die Mail, ist der Betrieb trotzdem angelegt; die Konsole bietet „Einladung erneut senden“ (`POST /api/platform/tenants/invitation`, `platform_resend_owner_invitation_v1`, nur solange der Betrieb keinen Inhaber hat).

**Kein Zugang für den Superadmin:** Wer den Betrieb anlegt, wird nicht Mitglied. In den Betrieb kommt man nur über die normale Einladung; der Superadmin lädt bei Bedarf sich selbst ein.

**Protokoll:** `platform.tenant_created` und `platform.owner_invitation_resent` in `platform_audit_events` (Quelle `admin_ui`, ohne die Adresse des Inhabers); im neuen Betrieb `tenant.created` und `invitation.created` / `invitation.resent` in `tenant_admin_audit_events`.

## Was fehlt (Ship D)

Plattform-Konsole (`/plattform`) → Betriebe → **Was fehlt** in der Zeile eines Betriebs öffnet die Checkliste dieses Betriebs (`platform_tenant_readiness_v1`, gleiches Gate wie die übrige Konsole: Eintrag in `platform_admins` **und** `aal2`). Sie zeigt nur den **Stand**: erledigt oder offen, dazu ein Statuswort. Es kommen keine Zugangsdaten, Tokens, Konto-IDs, Fehlermeldungen der Anbieter, E-Mail-Adressen, Logo-Pfade oder Worker-Namen zurück, und es wird nichts automatisch behoben: Einrichten muss der Betrieb selbst.

| Punkt (`id`) | Erledigt, wenn | Statuswort (`state`) |
|---|---|---|
| Inhaber (`owner`) | ein Inhaber ist Mitglied (Einladung angenommen) | `accepted`, `pending`, `expired`, `none` |
| Logo (`logo`) | Logo hochgeladen oder als URL gesetzt | `set`, `missing` |
| App-Icon (`icon`) | Icon-Satz hochgeladen | `set`, `missing` |
| Domain (`domain`) | eine Domain ist eingetragen – nur der gespeicherte Wert, keine DNS- oder HTTP-Prüfung (`domain` = der Wert) | `set`, `missing` |
| Rechtstexte (`legal`) | Anbieter ist nicht `none` | `none`, `manual`, `itrk` |
| Öffnungszeiten (`hours`) | mindestens ein Tag geöffnet (`openDays` 0–7) | `open`, `closed` |
| Zahlungsart (`payment`) | Stripe, PayPal oder SumUp verbunden (`providers` = Status je Anbieter aus `tenant_integrations`; Stripe und PayPal gelten wie im Checkout nur mit hinterlegtem Empfängerkonto als `connected`, sonst `pending`) | `connected`, `missing` |
| Kasse (`pos`) | HelloCash verbunden | Status aus `tenant_integrations` oder `not_connected` |
| E-Mail-Absender (`email`) | Absenderdomain bestätigt | `domain_status` aus `tenant_email_settings` oder `not_configured` |
| Usta (`usta`) | nur Information, zählt nicht mit (`required: false`): Usta an/aus, Worker an (`workersOn` von `workersTotal`), Zahl der für den Superagenten freigegebenen Bereiche (`superagentAreas`, IT immer), Schalter des Küchen-Agenten (`kitchenAgent` `on`/`off` aus `tenant_kitchen_agent_settings`, ohne Zeile `off`; docs/KUECHEN_AGENT.md) | `on`, `off` |

`done`/`total` zählen nur die neun Schritte ohne Usta. Ein gesperrter Betrieb wird genauso angezeigt (`isActive: false`). Jeder Abruf schreibt `platform.tenant_readiness_read` mit Betrieb und Zählern in `platform_audit_events`; abgelehnte Abrufe hinterlassen keine Zeile.

## Usta, Worker und Superagent (Ship B, nur Datenmodell)

Entscheidung des Inhabers 01.11.2026: Die Betriebe haben das Abo, also bekommt jeder Betrieb automatisch seinen Agenten. Nach außen heißt er nur **Usta** (Tenant-Superadmin); die Worker haben Namen nur im Backend. Alles bleibt **aus**, solange die KI aus ist; es gibt noch keine Laufzeit.

| Tabelle | Inhalt | Wer liest |
|---|---|---|
| `agent_areas` | die zehn Bereiche mit dem Worker-Namen: Marketing, Betrieb, Speisekarte & Preise, Einkauf, Rechnungswesen, Controlling, Kunden pseudonymisiert, Personal, IT, Recht | nur Service-Rolle |
| `tenant_agents` | ein Usta je Betrieb, Anzeigename fest „Usta“, `enabled = false` | Inhaber und Admins des Betriebs |
| `tenant_agent_workers` | ein Worker je Betrieb und Bereich, `enabled = false` | nur Service-Rolle |
| `tenant_superagent_grants` | je Betrieb und Bereich: für den Superagenten freigegeben? Start: nur IT; IT ist immer frei (Check-Constraint) | Inhaber und Admins des Betriebs |

Jeder neue Betrieb bekommt die Zeilen per Trigger (auch außerhalb der Konsole); bestehende Betriebe (Köfteman) bekommen sie mit der Migration. Über die Data API schreibt niemand in diese Tabellen; das Umschalten kommt später als auditierte RPC.

Der Superagent der Plattform sieht einen Bereich eines Betriebs nur, wenn er freigegeben ist. Stufe 1 bringt nur das Datenmodell mit den Freigaben; es gibt noch keine Superagent-Laufzeit. Die Durchsetzung im Backend (Prüfung der Freigabe je Betrieb und Bereich) und die Auditierung **jedes** Zugriffs in `platform_audit_events` kommen später mit dem Agenten-Gateway.

## Im Admin

- Die Konsole ist ein **eigener Bereich** des Admins mit eigener Adresse: `admin.koefteman.example/plattform` (Betriebe), `/plattform/systemzustand` und `/plattform/usta-testkueche`. Er hat eine eigene Seitenleiste nur mit **Betriebe**, **Systemzustand** und **Usta-Testküche** (`docs/USTA_TESTKUECHE.md`), oben „Plattform-Konsole“ statt eines Betriebs, keine Betriebsauswahl, keine Suche, keine Bestellannahme, keine Alarme und keinen Agenten. Solange er offen ist, lädt der Admin nichts aus einem Betrieb (keine Mitgliedschaft, Rolle, Logo, Bestellungen oder Live-Updates). Neu laden und Lesezeichen funktionieren: Der admin Worker beantwortet jeden Pfad, der keine Datei ist, mit der App (`not_found_handling` in `apps/admin/wrangler.jsonc`).
- Im Betrieb gibt es keine Gruppe „Plattform“ mehr. Ein Plattform-Admin findet im **Benutzermenü** (unten in der Seitenleiste) den Eintrag **Plattform-Konsole**; in der Konsole führt **Zum Betrieb** im Benutzermenü zurück. Beide Wechsel laden die Seite neu, damit nichts aus dem anderen Bereich weiterläuft.
- Wer nicht in `platform_admins` steht, sieht den Eintrag nie; ruft er `/plattform` auf, öffnet sich stattdessen sein Betrieb, ohne etwas von der Konsole zu zeigen. Die Rechte prüft weiterhin die Datenbank (`42501` ohne Eintrag und `aal2`).
- Beim ersten Öffnen: **Zwei-Faktor-Anmeldung einrichten** – QR-Code mit einer Authenticator-App scannen (oder den Schlüssel von Hand eintragen) und mit dem ersten Code bestätigen. Danach fragt die Konsole bei jeder neuen Anmeldung nur den sechsstelligen Code ab. Die Bestätigung gilt für die Sitzung.
- Der Agent gehört nicht zur Konsole (er arbeitet nur innerhalb eines Betriebs).

## Betriebsschritte (Inhaber)

Nichts davon läuft automatisch; die Migration ändert keine Auth-Einstellungen.

1. **TOTP im Supabase-Projekt einschalten bzw. prüfen:** Dashboard → Authentication → Multi-Factor → „TOTP (App Authenticator)“: *Enroll* und *Verify* an. (Bei lokalem Supabase: `[auth.mfa.totp] enroll_enabled = true`, `verify_enabled = true` in `supabase/config.toml`.) Ist es aus, sagt der Admin beim Einrichten „Die Zwei-Faktor-Anmeldung (TOTP) ist im Supabase-Projekt nicht eingeschaltet“.
2. **Migration einspielen** (Release-Runbook B5).
3. **Sich selbst eintragen** (SQL-Editor, nur der Inhaber):
   ```sql
   insert into public.platform_admins(user_id, note)
   select id, 'Inhaber' from auth.users where email = '<deine Anmelde-Adresse>';
   ```
4. Im Admin anmelden → Benutzermenü → Plattform-Konsole (oder direkt `/plattform` öffnen) → Authenticator-App einrichten.

## Lockout: Gerät mit der Authenticator-App verloren

Es gibt bewusst **keinen** Weg über den Admin oder per E-Mail. Wiederherstellung nur im **Supabase-SQL-Editor** (dort ist man über das Supabase-Konto angemeldet):

```sql
-- 1. Alle zweiten Faktoren des Kontos entfernen (Supabase legt sie in auth.mfa_factors ab).
delete from auth.mfa_factors where user_id = (select id from auth.users where email = '<deine Anmelde-Adresse>');
-- 2. Danach im Admin abmelden, neu anmelden und unter `/plattform` den Faktor neu einrichten.
```

Besteht der Verdacht, dass jemand anderes das Passwort oder die App hat: **zuerst** den Eintrag entfernen, dann Passwort ändern, dann Faktoren löschen und neu eintragen:

```sql
delete from public.platform_admins where user_id = (select id from auth.users where email = '<adresse>');
```

Die Rolle endet sofort (auch in laufenden aal2-Sitzungen, weil `is_platform_admin()` bei jedem Aufruf prüft).

## Protokoll ansehen

```sql
select created_at, actor, source, action, previous, next
from public.platform_audit_events order by id desc limit 50;
```
