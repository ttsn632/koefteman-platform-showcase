# Data-API-Rechte für neue Tabellen (Supabase ab 30.10.2026)

Ab dem 30.10.2026 vergibt Supabase in bestehenden Projekten für neue Tabellen und Sequenzen im Schema `public` keine Rechte mehr automatisch an `anon`, `authenticated` und `service_role` ([Supabase-Changelog 45329](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)). Supabase führt dafür in jedem Projekt aus:

```sql
alter default privileges for role postgres in schema public
  revoke select, insert, update, delete on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke usage, select on sequences from anon, authenticated, service_role;
```

Bestehende Tabellen behalten ihre Rechte. Eine frische Datenbank (Preview-Branch, lokales `supabase db reset`) legt aber jede Tabelle neu an und hat danach nur die Rechte, die eine Migration ausdrücklich vergibt. Ohne sie antwortet die Data API (PostgREST) mit `permission denied for table …` (Code `42501`), auch für `service_role`. RLS bleibt die Zugriffskontrolle, die Rechte sind die Voraussetzung dafür, dass eine Rolle die Tabelle überhaupt erreicht.

## Regel für Migrationen

Jede Migration, die in `public` eine Tabelle, einen View oder eine Sequenz anlegt, entscheidet in derselben Migration für jede der drei Rollen ausdrücklich: `grant` mit genau den Rechten, die die Rolle braucht, oder `revoke all … from <rolle>`, wenn sie keinen Zugriff haben soll. Nichts zu schreiben ist keine Entscheidung, sondern hängt vom Projektzustand ab.

```sql
create table public.beispiel (...);
alter table public.beispiel enable row level security;
revoke all on table public.beispiel from anon;
grant select on table public.beispiel to authenticated;
grant select, insert, update, delete on table public.beispiel to service_role;
-- nur für serial-Spalten; Identity-Spalten (generated ... as identity) brauchen keine Rechte auf ihre Sequenz
grant usage, select on sequence public.beispiel_nummer_seq to authenticated, service_role;
```

Spaltenrechte (z. B. `grant select (id, name) on public.products to anon`) sind davon nicht betroffen, sie kamen nie aus den Standardrechten.

## Automatische Prüfung

`supabase/tests/data_api_grants/run.sh` (auch `pnpm check:grants`, braucht Docker) spielt alle Migrationen in zwei Wegwerf-Containern ohne Netzwerk ein: einmal mit den alten Standardrechten des Images `supabase/postgres` und einmal nach dem Revoke oben, also wie ab dem 30.10.2026. Hat eine Rolle im alten Aufbau Data-API-Rechte (`select`, `insert`, `update`, `delete` auf Tabellen und Views, `usage`, `select` auf Sequenzen) auf ein Objekt, im neuen aber gar keine, kamen sie nur aus den Standardrechten. Die Prüfung schlägt dann fehl und nennt Objekt, Rolle und das fehlende Statement, z. B.:

```text
  missing: grant delete, insert, select, update on table public.beispiel to authenticated;   -- or: revoke all on table public.beispiel from authenticated;
```

Bekommt eine Rolle ausdrücklich weniger als die alten Standardrechte (z. B. nur `select`), ist das eine Entscheidung der Migration und kein Fehler. Sequenzen von Identity-Spalten prüft sie nicht, ein Insert zieht aus ihnen ohne Rechte auf die Sequenz.

## Bestehende Objekte (202610211900)

Die Prüfung fand 60 Tabellen und Views, auf die mindestens eine der drei Rollen nur über die alten Standardrechte zugreifen konnte. `supabase/migrations/202610211900_data_api_explicit_grants.sql` vergibt jedes Data-API-Recht auf Tabellen und Views, das bisher nur aus den Standardrechten kam, ausdrücklich, genau so, wie die alten Standardrechte es vergeben haben: für diese 60 Objekte, für Rollen, die auf einer Tabelle nur einen Teil ausdrücklich bekommen hatten (z. B. `insert`, `update`, `delete` auf `products` für `anon`, dessen `select` spaltenweise vergeben ist). Eine frische Datenbank hat damit auf Tabellen und Views dieselben Data-API-Rechte wie Produktion; Sequenzen von Identity-Spalten bekommen keine Rechte, ein Insert braucht sie nicht. In Produktion ändert die Migration nichts. Die Rechte enger zu fassen (z. B. `anon` auf internen Tabellen) ist eine eigene Entscheidung und nicht Teil dieser Migration.

Vor dem Einspielen in Produktion lässt sich prüfen, dass Produktion dieselben Rechte hat und die Migration dort nichts erweitert: `supabase/tests/data_api_grants/grants.sql` in Produktion ausführen und mit der Ausgabe auf einer frischen Datenbank mit allen Migrationen vergleichen.
