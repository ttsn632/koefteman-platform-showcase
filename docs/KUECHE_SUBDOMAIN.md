# Küche ohne Cloudflare Access (`kueche.koefteman.example`)

Stand: 11.11.2026. Wunsch des Inhabers: „kueche.koefteman.example ohne Cloudflare-Sperre bauen, Login mit kueche@koefteman.example wie gehabt“.

Das Küchentablet öffnet `https://kueche.koefteman.example` und meldet sich mit dem bestehenden Konto `kueche@koefteman.example`
(Rolle Küche) und dessen Passwort an. Davor sitzt **kein** Cloudflare Access (kein One-time PIN). Gezeigt werden die
Reiter **Übersicht, Bestellungen, Theke, Küche, Temperaturen und Stempeluhr** (Übersicht/Bestellungen/Küche: Stand 13.11.2026, Entscheidung des
Inhabers „A“; Theke im neuen Format: Wunsch des Inhabers vom 13.11.2026, „ja natürlich“; Temperaturen, das
HACCP-Temperaturprotokoll: Wunsch des Inhabers vom 25.11.2026, `docs/HACCP_TEMPERATUREN.md`; Karte an der Theke übers SumUp Solo:
Auftrag des Inhabers vom 27.11.2026, „der Betrag soll automatisch aufs Solo gehen“; Stempeluhr, die Zeiterfassung mit
persönlicher PIN: `docs/ZEITERFASSUNG.md`, 02.12.2026). „Mein Personalbogen“ gibt es nur
unter `admin.koefteman.example`, das unverändert hinter Cloudflare Access bleibt.

## Aufbau

- **Ein Worker, zwei Hosts.** `kueche.koefteman.example` ist eine zweite Custom Domain des Workers `koefteman-admin`. Es gibt
  keinen eigenen Worker und keine neuen Secrets. Der Worker erkennt den Host an der Var `KITCHEN_HOSTS` in
  `apps/admin/wrangler.jsonc`: Produktion `kueche.koefteman.example`, Staging `test-kueche.koefteman.example`. Jeder andere Host ist
  wie bisher der Admin.
- **Allowlist im Worker** (`apps/admin/src/kitchenHost.ts`). Auf dem Küchen-Host gibt es nur:

  | Pfad | Methode | Inhalt |
  |---|---|---|
  | `/` | GET | Küchenseite (`kueche.html`), mit `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `noindex` |
  | `/kundendisplay` | GET | Kundendisplay (`kundendisplay.html`, `docs/KUNDENDISPLAY.md`): nur lesen, Kopplung per Code, gleiche Schutz-Header |
  | `/kundendisplay.webmanifest` | GET | Web-App-Manifest des Kundendisplays (Vollbild) |
  | `/kiosk` | GET | Selbstbedienungs-Kiosk (`kiosk.html`, `docs/KIOSK.md`): Kopplung per Code, gleiche Schutz-Header |
  | `/kiosk.webmanifest` | GET | Web-App-Manifest des Kiosks (Vollbild) |
  | `/tv` | GET | TV-Speisekarte im Gastraum (`tv.html`, `docs/TV_SPEISEKARTE.md`): Kopplung per Code, liest nur öffentliche Daten, gleiche Schutz-Header |
  | `/tv.webmanifest` | GET | Web-App-Manifest der TV-Speisekarte (Vollbild, quer) |
  | `/api/kiosk/checkout`, `/api/kiosk/checkout/status`, `/api/kiosk/checkout/cancel` | POST | Kartenzahlung des Kiosks an seinem eigenen Solo; ohne Sitzung, mit Kiosk-Token, vorher je Anschluss gebremst (`kiosk_sumup_start`, `kiosk_sumup_poll`); das Koppeln eines Solos (`/api/kiosk/solo/*`) gibt es nur im Admin |
  | `/api/kiosk/checkout/resolve` | POST | Theke: eine nicht gebuchte oder unklare Kiosk-Kartenzahlung erneut bei SumUp prüfen und buchen (`docs/KIOSK.md`); nur mit Küchen-Sitzung |
  | `/assets/<datei>` | GET | gebaute JS/CSS-Dateien (Code, keine Daten) |
  | `/favicon.ico`, `/icons/<datei>` | GET | Restaurant-Icons (`docs/MANDANTEN_ICON.md`) |
  | `/api/config` | GET | öffentliche Supabase-URL und Anon-Key |
  | `/api/kitchen/login` | POST | Anmeldung der Küche (unten) |
  | `/api/hellocash/receipts/run` | POST | Belege anstoßen, wenn auf dem Board eine Bestellung angenommen oder an der Theke ein Verkauf gebucht wird; nur mit Küchen-Sitzung |
  | `/api/hellocash/receipts/print` | POST | „Bon drucken“ unter Bestellungen und der Bon eines Theke-Verkaufs (auch „Nochmal drucken“): kurzlebige Druck-URL des gebuchten HelloCash-Belegs für PassPRNT; nur mit Küchen-Sitzung |
  | `/api/hellocash/receipts/print-file` | GET | der Bon als schmales HTML, den PassPRNT abholt; nur mit dem kurzlebigen signierten Token aus `?t=` (2 Min., an Betrieb, Bestellung und Beleg gebunden), keine Sitzung |
  | `/api/sumup/theke-status` | POST | Theke: ist das Solo bereit (Cloud API eingeschaltet, Solo gekoppelt)? Antwort nur `readerReady`, `enabled`, `connected`, `readerName`, keine Schlüssel; nur mit Küchen-Sitzung, Bremse unten |
  | `/api/sumup/checkout` | POST | Theke: Kartenzahlung am Solo starten (`idempotencyKey`, `amountCents`); nur mit Küchen-Sitzung, Bremse unten |
  | `/api/sumup/checkout/status` | POST | Theke: Status der Kartenzahlung (auch Wiederaufnahme nach Neuladen); nur mit Küchen-Sitzung, Bremse unten |
  | `/api/sumup/checkout/cancel` | POST | Theke: Kartenzahlung am Solo abbrechen; nur mit Küchen-Sitzung, Bremse unten |

  Alles andere beantwortet der Worker mit **404**, bevor Admin-Code läuft: Admin-Seite, `/plattform`, `/passwort-neu`,
  `/ocr`, `/scan`, der Netzdruck-Pfad sowie jede andere `/api`-Route (die übrigen SumUp-Routen: Zugangsdaten speichern
  und löschen, Solo koppeln und entkoppeln, der Schalter „Cloud-API an der Theke nutzen“, der Verbindungsstatus mit
  Merchant Code und Reader-ID, der Webhook; „Mein Personalbogen“ und alle anderen Personal-Routen, Usta, Suche, Umsätze,
  Einstellungen, Team, Integrationen …). Erstattungen gibt es als Route ohnehin nicht. Damit der Worker jeden Pfad sieht, auch `/assets/…` (sonst lieferte die SPA-Rückfallseite der Assets dort die
  Admin-Seite aus), steht `run_worker_first` auf `true`.
  Auf dem Admin-Host reicht der Worker diese Pfade unverändert an die Assets weiter.
- **Küchenseite** (`apps/admin/kueche.html`, `src/KitchenApp.tsx`). Keine Seitenleiste: oben eine Leiste mit dem
  Betrieb, den sechs Reitern als großen Knöpfen zum direkten Antippen (56 px hoch, auch mit Handschuhen; der offene
  Reiter in Tinte gefüllt, die Zahl neuer Bestellungen rot an „Bestellungen“; Schrift Geist, selbst gehostet), dem
  Alarm für neue Bestellungen und „Abmelden“ rechts (Entscheidung des Inhabers 02.12.2026: „in der küche keine
  seitenleiste sondern oben die menüpunkte zum direkt anklicken“). Auf dem Tablet quer steht alles in einer Zeile, auf
  schmaleren Bildschirmen (Tablet hochkant) die Reiter in einer eigenen Zeile darunter, seitlich scrollbar, wenn sie
  nicht passen. Die Seite darunter hat die volle Breite. Die Reiter sind dieselben, die die Rolle Küche im Admin hat
  (dort ebenfalls als Reiterleiste statt Seitenleiste, in derselben Reihenfolge, mit denselben Namen und „Abmelden“ am
  rechten Ende; `navLayoutFor` und `navTabs` in `src/sidebarModel.ts`):
  - **Übersicht** (`Overview`): offene Bestellungen, Wartezeit, „Kasse heute“ (unten), „Jetzt zu tun“, Board-Kacheln Küche
    und Theke. Den Umsatz-Verlauf und andere Tage sieht die Rolle Küche nicht. „Jetzt zu tun“ und die Kachel Küche richten sich hier nach dem Küchen-Board (`showsOnOpsBoard`):
    Theke-Bestellungen sind kein Schritt „zubereiten“ und zählen in der Kachel („… neu · … in Arbeit“) nicht
    mit (Entscheidung des Inhabers 13.11.2026, Option B); Telefon-Bestellungen stehen auf dem Küchen-Board und zählen mit
    (`docs/KITCHEN_DELIVERY_UX.md` „Telefon-Bestellungen“). Auf `admin.koefteman.example` bleibt die Übersicht unverändert.
  - **Bestellungen** (`Operations` im Modus `orders`): Liste und Detail, Annehmen, Status, Stornieren, „Bar kassiert?“ beim
    Abschließen einer offenen Barzahlung (ohne „Barzahlung bestätigen“, `canConfirmPayments`), „Bon drucken“ (PassPRNT oder Netzdrucker). Preise sieht die Küche nicht.
    Theke-Bestellungen stehen hier zur Information in der Liste.
  - **Theke** (`Counter`, dieselbe Theke wie im Admin, `docs/THEKE.md`): Verkauf an der Theke und Telefonbestellung,
    Bar mit Rückgeld, Bon über Netzdrucker oder PassPRNT, „Nochmal drucken“. **Karte wie im Admin:** Hat der Inhaber im
    Admin die Cloud API eingeschaltet und ein Solo gekoppelt (`docs/SUMUP.md`, Schalter „Cloud-API an der Theke nutzen“),
    geht der Betrag bei „Karte“ automatisch aufs Solo; bei Erfolg bucht die Theke selbst, Abbruch, Ablehnung oder
    Zeitüberschreitung buchen nichts, Wiederaufnahme nach Neuladen und „unklar“ wie in `docs/SUMUP.md`. Ist die Cloud API
    aus (oder kein Solo gekoppelt), bleibt es beim manuellen Ablauf: Betrag am Terminal eintippen, Kunde zahlen lassen,
    dann „Karte bezahlt“. Ob das Solo bereit ist, fragt die Seite über `/api/sumup/theke-status`, wie im Admin.
    Zugangsdaten, Koppeln und der Schalter bleiben im Admin. Wie für die Rolle Küche im Admin gibt es keine „Freie Position…“
    (nur Inhaber/Admin) und kein „Lade öffnen“ ohne Verkauf (die Datenbank lehnt Küche ab). Die Theke füllt den Bildschirm
    unter der Leiste genau aus; Summe und Bar/Karte bleiben stehen.
  - **Küche** (Standard): Küchen-Board (`Operations` im Modus `kitchen`) und die Alarm-Einstellung dieses Geräts.
  - **Temperaturen** (`src/Haccp.tsx`, `docs/HACCP_TEMPERATUREN.md`): Temperaturen der Kühlgeräte bei Öffnung und
    Schluss, Kerntemperatur, Nachtragen. Zur Öffnung und zum Ladenschluss erscheint über jedem Reiter von selbst der
    Dialog „Temperaturen eintragen“, bis die Werte eingetragen sind („Später erinnern“: 15 Minuten).
  - **Stempeluhr** (`src/TimeClock.tsx`, `docs/ZEITERFASSUNG.md`): Namen antippen, Kommen / Pause / Gehen, eigene PIN.
    Die Kacheln zeigen Vorname und Anfangsbuchstaben der Mitarbeiter mit PIN. Die Uhr spricht nur mit der Datenbank
    (`time_clock_roster_v1`, `time_clock_punch_v1` unter der Küchen-Sitzung); eine neue Worker-Route gibt es nicht.
    Monatsliste, Korrekturen und PINs gibt es nur im Admin.

  **Sichtbarer Alarm** (Wunsch des Inhabers 18.11.2026: „neben dem ton auch visuel eine benachrichtigung egal in welchem
  reiter der user gerade unterwegs ist“, `NewOrderOverlay` in `src/useNewOrderAlerts.tsx`). Zusätzlich zum Ton liegt bei
  einer neuen Bestellung ein großes rotes Banner über dem offenen Reiter (auch über der Theke) mit Nummer, Abholung oder
  Lieferung, Uhrzeit und Kunde. Mehrere Bestellungen stehen darin untereinander (neueste oben, ab der vierten „und …
  weitere“) unter einer Zahl („3 neue Bestellungen“). Es bleibt, bis jemand tippt: auf eine Bestellung öffnet sie unter
  Bestellungen, „Ausblenden“ schließt das Banner; beides nur auf diesem Gerät und ohne die Bestellung zu ändern. Eine
  später eingehende Bestellung zeigt es wieder, eine angenommene (auch auf einem anderen Gerät) verschwindet von selbst.
  Es gilt für dieselben Bestellungen wie der Ton (annehmbar, Bestellarten aus der Alarm-Einstellung), auch wenn der Ton
  ausgeschaltet ist; einen eigenen Schalter hat es nicht. Ton, Annahme und Alarm-Pille bleiben unverändert. Ist der
  Browser-Tab im Hintergrund, blinkt der Tab-Titel („🔔 (1) Neue Bestellung · Küche“ im Wechsel mit „(1) Neu · Küche“)
  und hört auf, sobald der Tab wieder vorne ist.

  Der offene Reiter steht in der Adresse (`#uebersicht`, `#bestellungen`, `#theke`, `#temperaturen`, `#stempeluhr`, ohne Zusatz: Küche). So öffnet ein
  Neuladen oder die Rückkehr aus PassPRNT (Bon an der Theke) denselben Reiter. Links in Übersicht und Bestellungen führen
  nur zu diesen sechs Reitern („Theke öffnen“ und die Kachel Theke der Übersicht öffnen den Reiter Theke).
  Die Admin-Oberfläche (`App.tsx`, Seitenleiste des Admins, „Mein Personalbogen“, Einstellungen, Suche, Usta)
  wird auf diesem Host nicht geladen.
- **Kasse heute** (Inhaber 02.12.2026: „in übersicht muss die küche sehen wieviel umsatz sie täglich gemacht haben,
  damit sie die kasse zählen können“; `src/TillToday.tsx`, `src/tillTodayModel.ts`). Auf der Übersicht der Rolle Küche
  (hier und im Admin) eine Karte mit **Bar in der Kasse** groß (der Betrag, der in der Kasse liegen sollte), **Karte
  (SumUp)**, **Online** (Stripe, PayPal) und der Zahl der bezahlten **Bestellungen** (stornierte nicht mitgezählt, ihre
  Zahl daneben). Nur **heute**: von Mitternacht in der Zeitzone des Betriebs bis jetzt, live (bei jeder Änderung einer
  Bestellung und jede Minute neu gelesen). Die Zahlen kommen aus einer schmalen RPC, `get_kitchen_till_today_v1(p_tenant_id)`
  (Migration `supabase/migrations/202612022001_kitchen_till_today.sql`): nur für Küche, Kasse, Inhaber und Admin, ohne
  Parameter für einen anderen Tag, nur Summen und Anzahlen, keine Bestellung, kein Kunde, keine Zeile. Gezählt wird wie
  bei den HelloCash-Belegen (`docs/HELLOCASH.md` „Belege“): ein Verkauf zählt, wenn seine Zahlung **bezahlt** ist (Bar
  beim Kassieren, Karte an der Theke, am Kiosk oder am Solo, online beim Zahlungseingang); storniert oder erstattet zählt
  er nicht (in HelloCash hebt der Stornobeleg ihn auf). Brutto ist der Bestellbetrag (alle Zeilen, Liefergebühr und
  Pfand, nach Rabatten).

  **Unterschiede zum Z-Bon** (Tagesabschluss aus HelloCash, `docs/HELLOCASH.md` „Z-Bericht“), wenn man beide vergleicht:
  1. *Tagesgrenze:* hier Mitternacht; der Z-Bon reicht vom letzten Abschluss bis zum Abschluss, wann immer die Kasse ihn
     macht. Verkäufe nach Mitternacht vor dem Abschluss stehen im Z-Bon des Vortags, hier schon am neuen Tag.
  2. *Zeitpunkt:* hier zählt der Tag, an dem die Bestellung einging; HelloCash bucht beim Bezahlen (Bar bei der
     Übergabe). Eine Bestellung von gestern, die heute bar kassiert wird, steht hier gestern, im Z-Bon heute.
  3. *Nur Bestellungen der Plattform:* Online, Theke, Telefon und Kiosk. Was jemand direkt in HelloCash an der Kasse
     bucht, steht nur im Z-Bon.
  4. *Belege aus oder im Testmodus:* Sind „Belege an HelloCash“ aus, im Testmodus oder ein Beleg nicht gebucht, fehlt der
     Verkauf im Z-Bon; hier zählt er trotzdem.
  5. *Stornos:* hier fallen stornierte und erstattete Bestellungen ganz heraus (Umsatz nach Stornos); der Z-Bon zeigt sie
     zusätzlich als Stornobelege.
  6. *Anders als „Umsatz heute“ im Admin:* der zählt auch angenommene, noch nicht kassierte Bar- und Kartenbestellungen
     und online nur reservierte (authorized) Zahlungen; „Kasse heute“ zählt nur Bezahltes, also was in der Kasse sein muss.
- **Kundendaten sichtbar.** Unter Bestellungen stehen im Detail einer Bestellung Name, **Telefon, E-Mail und
  Lieferadresse** des Kunden, und die Übersicht zeigt Kundennamen. Die Datenbank gab der Küchen-Sitzung diese Daten auch
  vorher schon (das Board lädt sie, zeigt sie aber nicht). Neu ist, dass sie auf diesem öffentlich erreichbaren Host
  sichtbar sind, geschützt durch das Küchen-Passwort und die Anmelde-Bremse. Wer sie dort nicht haben will, muss die Rolle
  Küche in der Datenbank beschränken. Das wirkt dann auch auf `admin.koefteman.example`.
- **Theke auf dem Küchen-Host.** Sie bucht echte Verkäufe (HelloCash) mit den Rechten der Rolle Küche, die sie im Admin
  schon hat (`create_counter_order_v1` mit Bar oder Karte als bezahlt, Storno nur unbezahlt, Bon; `docs/THEKE.md`). Neue
  Datenbank-Rechte braucht es nicht: Beleg-Anstoß, Druck-URL und Druck-HTML sind freigegeben, dazu die vier Solo-Routen
  der Theke (Tabelle oben).
- **Solo an der Theke auf dem Küchen-Host.** Der Worker nimmt dieselben Handler wie im Admin (`src/sumupApi.ts`:
  gleiche Prüfungen, Idempotenz und Bindung an den Betrieb). Vorher prüft er auf diesem Host: (1) die **Bremse** je
  Anschluss (`consume_rate_limit_v1`, Migration `supabase/migrations/202611271401_kitchen_sumup_rate_limit.sql`):
  Kartenzahlung starten (`kitchen_sumup_start`) 60-mal in 10 Min., Bereitschaft, Status und Abbruch
  (`kitchen_sumup_poll`) 1200-mal in 10 Min. (die Theke fragt den Status alle 1,5 Sekunden ab); danach 429 mit Wartezeit
  („Zu viele Versuche in kurzer Zeit …“). Wie die anderen Worker-Bremsen lässt sie bei einem Ausfall (oder ohne die
  Migration) durch und loggt `rate_limit_unavailable`. (2) die **Küchen-Sitzung**: Rolle Küche in genau dem Betrieb der
  Anfrage (`get_tenant_access_v1` unter dem Token der Sitzung); Inhaber, Admin, Service, Kasse, fremde Betriebe und
  Anfragen ohne Sitzung werden abgelehnt (403/401), bevor SumUp-Daten gelesen werden. Der Betrieb ist damit immer einer
  der Sitzung; welche SumUp-Zugangsdaten gelten, entscheidet der Worker allein aus diesem Betrieb. Schlüssel verlassen
  den Worker nicht. SumUp bekommt bei einem Checkout von diesem Host keine `return_url` (der Webhook ist hier nicht
  freigegeben); das Ergebnis holt die Theke wie im Admin über die Statusabfrage, die bei SumUp nachfragt. Wer das
  Küchen-Passwort kennt, kann damit von überall Theke-Verkäufe buchen und einen Betrag aufs Solo im Laden schicken; belastet
  wird eine Karte nur, wenn sie dort am Solo vorgehalten wird. Eine zusätzliche Sperre des Hosts auf das Netz des
  Restaurants (Cloudflare WAF) ist nicht eingerichtet.
- **Daten.** Das Board liest und schreibt wie im Admin direkt bei Supabase, mit der Sitzung des Kontos. Was das Konto
  sehen und ändern darf, legt die Datenbank fest (RLS und Spaltenwächter der Rolle `kitchen`). Der Küchen-Host gibt dem
  Konto **keine** zusätzlichen Rechte. Eine eigene Migration für die Küchen-Rechte ist nicht nötig. Die Datenbank kennt den
  Host nicht: Mit derselben Sitzung kann das Küchenkonto über die Supabase-API dasselbe wie heute im Admin unter
  `admin.koefteman.example` (Rolle Küche: Bestellungen, Theke, Temperaturen). Nur diese Seite und der Worker beschränken den Küchen-Host auf
  Übersicht, Bestellungen, Theke, Küche, Temperaturen und Stempeluhr.

## Anmeldung

`POST /api/kitchen/login` mit E-Mail und Passwort, nur auf dem Küchen-Host:

1. **Bremse zuerst.** Jeder Versuch zählt in der Datenbank (`consume_kitchen_login_limit_v1`, Migration
   `supabase/migrations/202611111201_kitchen_login_rate_limit.sql`). Grenzen pro E-Mail-Adresse: 5 Versuche in 15 Min.,
   30 in 24 Std. Grenzen pro Anschluss (IPv4-Adresse bzw. IPv6-/64): 10 in 15 Min., 50 in 24 Std. Danach ist die Anmeldung
   für den Rest des Zeitfensters gesperrt (kurze Sperre, höchstens 15 Min. bzw. bis zum Ende des Tagesfensters). Die Seite
   zeigt: „Zu viele Anmeldeversuche. Die Anmeldung ist für N Minuten gesperrt.“ Gespeichert werden nur HMACs, keine Adresse
   und keine E-Mail. Ist die Bremse nicht erreichbar (oder die Migration fehlt), ist die Anmeldung hier gesperrt
   („Die Anmeldung ist gerade nicht möglich.“). Bei einem Ausfall gibt die Bremse also nie frei.
2. **Passwort** prüft Supabase Auth (`/auth/v1/token?grant_type=password`). Dahinter gilt Supabases eigene Grenze
   (`docs/MISSBRAUCHSSCHUTZ.md`, „Anmeldung und Passwort vergessen“).
3. **Rolle.** Der Worker liest unter der neuen Sitzung alle Mitgliedschaften des Kontos (`tenant_users`,
   `get_tenant_access_v1`). Zugelassen ist ein Konto nur, wenn es in **jedem** seiner Betriebe die Rolle **Küche** hat.
   Inhaber, Admin, Service, Kasse, Fahrer und Kunden werden abgelehnt. Das gilt auch für ein Konto, das in einem Betrieb
   Küche und in einem anderen Inhaber ist. Bei einer Ablehnung widerruft der Worker die neue Sitzung sofort und gibt kein
   Token heraus (403 „Dieses Konto ist für die Küche nicht freigegeben.“). Entscheidung: **kein Inhaber-Zugang** auf dem
   Küchen-Host. Der Inhaber arbeitet weiter unter `admin.koefteman.example` hinter Access. So kann eine Sitzung, die über den
   öffentlichen Host entsteht, nie mehr als Küchenrechte tragen.
4. **Sitzung.** Die Seite übernimmt die Sitzung (`supabase.auth.setSession`). Supabase speichert sie im Browser des Tablets
   (eigener Speicher je Host, getrennt vom Admin) und erneuert sie selbst. Das Tablet bleibt angemeldet, bis jemand
   „Abmelden“ tippt oder die Sitzung in Supabase endet. Fällt die Verbindung kurz aus, bleibt die Anmeldung bestehen; die
   Seite bietet „Erneut versuchen“.

Weder E-Mail noch Passwort noch Tokens landen im Log. Die Logzeile enthält nur Route, Status und Fehlerklasse.

Ein Konto wird hier nicht angelegt und kein Passwort gesetzt oder zurückgesetzt. „Passwort vergessen?“ gibt es auf dem
Küchen-Host nicht; ein neues Passwort setzt der Inhaber wie bisher über den Admin bzw. `docs/AUTH_RECOVERY.md`.

## Einrichtung durch den Inhaber (Cloudflare- und Supabase-Dashboard)

Reihenfolge einhalten. **Die Domain erst anhängen, wenn der Code live ist:** Vorher kennt der Worker den Küchen-Host
nicht und würde unter `kueche.koefteman.example` den ganzen Admin ohne Access ausliefern.

1. **Migrationen einspielen** (vor dem Merge/Deploy, Release-Runbook `docs/security/DEV-002-RELEASE-RUNBOOK.md`):
   `supabase/migrations/202611111201_kitchen_login_rate_limit.sql`. Ohne sie ist nur die Anmeldung auf dem Küchen-Host
   gesperrt; der Admin ist nicht betroffen. Für das Solo an der Theke zusätzlich
   `supabase/migrations/202611271401_kitchen_sumup_rate_limit.sql`; ohne sie läuft die Theke, aber ohne Bremse (Log
   `rate_limit_unavailable`).
2. **PR mergen** und prüfen, dass Workers Builds die neue Version von `koefteman-admin` live geschaltet hat
   (`docs/CLOUDFLARE_DEPLOYMENT.md`, „Aktives Deployment prüfen“).
3. **Cloudflare Zero Trust → Access → Applications:** prüfen, dass **keine** Application `kueche.koefteman.example` abdeckt.
   Die Application für `admin.koefteman.example` bleibt **unverändert** (nicht auf `*.koefteman.de` erweitern, keine Bypass-Regel
   für den Admin anlegen). Gibt es eine Wildcard-Application `*.koefteman.de`, für `kueche.koefteman.example` eine eigene
   Application mit Policy-Aktion **Bypass** anlegen, die nur diesen Hostnamen enthält.
4. **Workers & Pages → `koefteman-admin` → Settings → Domains & Routes → Add → Custom domain:** `kueche.koefteman.example`.
   Cloudflare legt den DNS-Eintrag und das Zertifikat selbst an. Steht unter DNS schon ein Eintrag `kueche`, ihn vorher
   löschen.
5. **Prüfen** (ohne Anmeldung):
   - `https://kueche.koefteman.example` zeigt „KÜCHE – Anmelden“ ohne Access-Seite (kein One-time PIN).
   - `https://kueche.koefteman.example/plattform` und `https://kueche.koefteman.example/api/stripe/status` liefern 404.
   - `https://admin.koefteman.example` fragt weiter nach dem Access-Login.
6. **Am Tablet:** `https://kueche.koefteman.example` öffnen, mit `kueche@koefteman.example` und dem bestehenden Passwort anmelden,
   ggf. „Ton aktivieren“ und „Bildschirm anlassen“ tippen, als Lesezeichen bzw. Home-Bildschirm-App ablegen.
7. **Supabase → Authentication → Sessions** (nur falls geändert): „Time-box user sessions“ und „Inactivity timeout“
   müssen aus bleiben (Standard), sonst meldet sich das Tablet nach Ablauf ab. In **URL Configuration** ist nichts
   einzutragen: Der Küchen-Host nutzt keine Mail-Links und keine Weiterleitungen.

Staging: dasselbe mit `test-kueche.koefteman.example` am Worker `koefteman-admin-staging` (Schritte 3–5). Das ist optional.

**Rückbau:** Custom Domain `kueche.koefteman.example` am Worker entfernen. Danach ist der Küchen-Host weg, der Admin bleibt
unverändert.

## Tests

- `apps/admin/tests/kitchen-host.test.mjs`: Allowlist (Seiten- und API-Pfade auf dem Küchen-Host 404, ohne Aufruf von
  Datenbank, Anbietern oder Assets, auch mit Küchen-Sitzung; darunter die SumUp-Routen außer den vier der Theke, Personal, Usta und Suche), Rollenprüfung
  (Anmeldung, Beleg-Anstoß und Druck-URL nur für Küche), Druck-HTML nur mit gültigem, nicht abgelaufenem Token, Bremse
  (429 mit Wartezeit, Sperre nach Fehlversuchen, schließt bei Ausfall), keine personenbezogenen Daten im Log, Admin-Host
  unverändert, `wrangler.jsonc`, Build-Ausgabe `dist/kueche.html` (startet die Küchen-App mit Übersicht und Board, ohne
  Admin-App und Personalbogen, mit der Theke).
- `apps/admin/tests/kitchen-host-sumup.test.mjs`: die vier Solo-Routen auf dem Küchen-Host (Bereitschaft ohne Schlüssel,
  Start, Status bis „bezahlt“, Wiederaufnahme ohne zweiten Checkout, Abbruch, keine `return_url`), nur Küchen-Sitzung im
  eigenen Betrieb (Inhaber, Kasse, Service, Kunde, fremder Betrieb, ohne Sitzung abgelehnt, bevor SumUp gefragt wird),
  Bremse (429 vor Sitzung und SumUp, Ausfall lässt durch), Zugangsdaten, Koppeln, Schalter, Status mit Details, Webhook
  und andere Methoden weiter 404; Admin-Host unverändert (mit `return_url`, ohne Bremse).
- `apps/admin/tests/kitchen-host-tabs.test.mjs`: die Küchenseite in jsdom: genau die Reiter Übersicht, Bestellungen,
  Theke, Küche, Temperaturen, Stempeluhr (Küche öffnet als Standard), kein Personalbogen, Reiter in der Adresse, Links nur zu diesen Reitern; die
  Theke bucht bei ausgeschalteter Cloud API eine Kartenzahlung manuell („Karte bezahlt“, ohne Solo-Checkout), bei
  eingeschalteter schickt sie den Betrag aufs Solo und bucht nach „bezahlt“ einmal; sie zeigt weder „Freie Position…“
  noch „Lade öffnen“.
- `supabase/tests/kitchen_sumup/run.sh`: die Bremse der Solo-Routen in einer Wegwerf-Datenbank (60 Starts und 1200
  Abfragen je Anschluss in 10 Min., IPv6-/64, nur HMACs, frühere Vorgänge bleiben).
- `supabase/tests/kitchen_login/run.sh`: die Bremse in einer Wegwerf-Datenbank (nur Service-Role, 5 je Adresse, 10 je
  Anschluss, IPv6-/64, nur HMACs).
- `apps/admin/tests/kitchen-topnav.test.mjs`: Reiter statt Seitenleiste für die Rolle Küche im Admin (Desktop, Tablet,
  Telefon), genau die Seiten der Rolle in der Reihenfolge und mit den Namen des Küchen-Hosts, „Abmelden“ am rechten Ende,
  alle anderen Rollen behalten die Seitenleiste.
- `apps/admin/tests/till-today.test.mjs` und `kitchen-host-tabs.test.mjs`: „Kasse heute“ nur für die Rolle Küche, die
  Antwort der RPC streng gelesen, die Karte mit Bar, Karte, Online und Bestellungen.
- `supabase/tests/kitchen_till_today/run.sh`: `get_kitchen_till_today_v1` in einer Wegwerf-Datenbank (nur der Betrieb als
  Parameter, nur Küche, Kasse, Inhaber und Admin des Betriebs, bezahlt nach Zahlart, storniert und erstattet nicht
  mitgezählt, gestern, später und anderer Betrieb ausgeschlossen, Tag in der Zeitzone des Betriebs, nur Summen).
