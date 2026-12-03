// ENTWURF – the terms below are a draft for the owner's legal review (docs/GEWINNSPIEL.md, open question F1). They are
// shown without a draft marker on the public page; change the wording only together with the owner. Version
// teilnahme-2026-11-25 (202611251901, owner's decisions of 25.11.2026): automatic participation with a purchase (every
// active account not declared 14/15 or 16/17 with a paid online Köfte im Brot since the account's creation, no click;
// lots counted from the account's creation, also for earlier participants), the free sign-up stays; from 18, age proof
// by ID at the prize handover, under 18 only with the parents' consent, otherwise a new draw; objection/opt-out by
// e-mail to info@koefteman.de; accounts declared 14/15 (and 16/17) never take part automatically; privacy: the age
// group of the account, legal basis Art. 6 (1) (f) GDPR for the automatic participation with the right to object.
// Version teilnahme-2026-11-20b (202611202101, owner's decision of 20.11.2026): entry deadline 05.12.2026 17:00 (was 16.12.2026
// 20:00) and the draw on 05.12.2026 after it with an external random draw service (was 18.12.2026); nothing else
// changed. Version teilnahme-2026-11-20 (202611201801, owner's decisions of 20.11.2026): the only prize is a Segway-Ninebot E3 D
// E-Scooter, named without a value; 1 extra lot per Köfte im Brot (also inside a menu, quantity counts) in a paid, not
// cancelled online order of the participant's account, no maximum and no minimum order value. Otherwise as version
// teilnahme-2026-11-17 (202611172001, owner's decisions of 16.11.2026): the raffle is for everyone from 18 with residence
// in Germany, addressed to Bad Nauheim without proof of residence; online sign-up on /gewinnspiel only with "Ich bin
// mindestens 18 Jahre alt"; 14-17 only after the verification at the food truck with a parent (signed consent form),
// entered by the restaurant; nobody under 14; staff and their relatives excluded. 1 lot without purchase; extra lots
// until the deadline; cash counts once booked as paid. Older
// /schueler entries count after the 18+ confirmation or the in-person consent. Data: the 18+ confirmation (its time
// only) and the advertising source (campaign codes only, no click id) are new; deleted with the raffle data, at the
// latest 31.01.2027. TikTok disclaimer. Everything only for students is gone; the student offer applies regardless.
// Kept from the earlier versions as set by the owner: organiser from the Impressum, e-scooter age, no cash, no legal recourse, handover at the food truck (minors with consent), exclusion for
// false entries, early end for an important reason, no passing on of the data.
import { useEffect, useState } from 'react';
import { SiteFooter } from './LegalViews';
import { legalPage, loadLegalText, sanitizeLegalHtml, type LegalText } from './legal';
import { RAFFLE_TIKTOK_DISCLAIMER, RAFFLE_MINOR_NOTE } from './raffle';
import { RAFFLE_PATH, RAFFLE_TERMS_TITLE } from './schueler';
import { SocialLinks } from './SchuelerParts';

const IMG = '/images/schueler';
export type Organizer = { status: 'loading' } | { status: 'ready'; impressum: LegalText | null } | { status: 'error' };

// The organiser's details are the Impressum of the business on this domain (the same text /impressum shows), not a copy.
function useImpressum(supabase: any): Organizer {
  const [state, setState] = useState<Organizer>({ status: 'loading' });
  useEffect(() => {
    if (!supabase) { setState({ status: 'error' }); return; }
    let active = true;
    void (async () => {
      try {
        const { data: tenant, error } = await supabase.from('tenants').select('id').eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
        if (error || !tenant) throw new Error('no tenant');
        const impressum = await loadLegalText(supabase, tenant.id, 'impressum');
        if (active) setState({ status: 'ready', impressum });
      } catch {
        if (active) setState({ status: 'error' });
      }
    })();
    return () => { active = false; };
  }, [supabase]);
  return state;
}

// koefteman.de/teilnahme: the raffle's terms of participation, in the flyer's colours with a plain text layout.
export default function TeilnahmePage({ supabase }: { supabase: any }) {
  return <Teilnahme organizer={useImpressum(supabase)}/>;
}

export function Teilnahme({ organizer }: { organizer: Organizer }) {
  const impressumPath = legalPage('impressum').path;
  useEffect(() => { document.title = RAFFLE_TERMS_TITLE; }, []);
  return <div className="schueler sch-terms">
    <header className="sch-terms-head">
      <a href={RAFFLE_PATH} aria-label="Köfteman – zum Gewinnspiel"><img className="sch-logo" src={`${IMG}/logo.webp`} alt="Köfteman" width={720} height={124}/></a>
    </header>
    <div className="sch-terms-band">
      <p className="sch-kicker">Gewinnspiel</p>
      <h1 className="sch-anton">Teilnahmebedingungen</h1>
      <p>Für alle ab 18 in Bad Nauheim<br/>Ziehung am 05.12.2026</p>
    </div>

    <main className="sch-terms-body">
      <section aria-labelledby="t-veranstalter">
        <h2 id="t-veranstalter" className="sch-anton">1. Veranstalter</h2>
        <p>Veranstalter des Gewinnspiels ist Köfteman. Die vollständigen Angaben zum Veranstalter stehen im <a href={impressumPath}>Impressum</a>.</p>
        {organizer.status === 'loading' && <p className="sch-terms-muted">Wird geladen …</p>}
        {organizer.status === 'ready' && organizer.impressum && <div className="sch-terms-impressum legal-body" dangerouslySetInnerHTML={{ __html: sanitizeLegalHtml(organizer.impressum.html) }}/>}
      </section>
      <section aria-labelledby="t-wer">
        <h2 id="t-wer" className="sch-anton">2. Wer darf mitmachen?</h2>
        <p>Teilnehmen dürfen alle ab 18 Jahren mit Wohnsitz in Deutschland. Das Gewinnspiel richtet sich an alle in Bad Nauheim; einen Wohnort-Nachweis brauchst du nicht. Für die Teilnahme fragen wir nicht nach deinem Geburtsdatum.</p>
        <ul>
          <li><strong>Automatisch mit Kauf:</strong> Bestellst du mit deinem Kundenkonto online auf koefteman.de ein Köfte im Brot (auch im Menü) und ist die Bestellung bezahlt, nimmst du automatisch teil und bekommst eine Teilnehmernummer. Du musst dafür nichts anklicken. Das gilt für jedes aktive Kundenkonto, für das ein Alter ab 18 Jahren angegeben ist (bei älteren Konten: das bei der Altersangabe nicht „14–15“ oder „16–17“ gewählt hat).</li>
          <li><strong>Ab 18 ohne Kauf</strong> meldest du dich online auf <a href={RAFFLE_PATH}>koefteman.de/gewinnspiel</a> an und bestätigst dort, mindestens 18 Jahre alt zu sein.</li>
          <li><strong>Mit 14 bis 17</strong> gibt es keine Online-Anmeldung und keine automatische Teilnahme. {RAFFLE_MINOR_NOTE} Ein Elternteil bzw. Erziehungsberechtigter kommt mit dir zu unserem Wagen (Am Eleonorenring 45), füllt dort unsere Einverständniserklärung aus und unterschreibt sie. Wir tragen dich dann mit deinem Kundenkonto ein.</li>
          <li><strong>Unter 14</strong> kannst du nicht teilnehmen.</li>
        </ul>
        <p><strong>Altersnachweis:</strong> Bei der Übergabe des Gewinns zeigst du uns deinen Ausweis. Ist die Gewinnerin oder der Gewinner unter 18, übergeben wir den Gewinn nur mit der Zustimmung der Eltern bzw. Erziehungsberechtigten; ohne sie ziehen wir neu.</p>
        <p><strong>Nicht teilnehmen:</strong> Du kannst der automatischen Teilnahme jederzeit widersprechen oder dich vom Gewinnspiel abmelden: Schreib eine E-Mail an <a href="mailto:info@koefteman.de">info@koefteman.de</a>. Dann schließen wir deine Teilnehmernummer aus, und deine Lose zählen nicht. Hast du noch keine Teilnehmernummer, tragen wir deinen Widerspruch ein, und du nimmst auch mit späteren Bestellungen nicht automatisch teil.</p>
        <p>Mitarbeiterinnen und Mitarbeiter von Köfteman und ihre Angehörigen sind vom Gewinnspiel ausgeschlossen.</p>
        <p>Wer sich früher auf koefteman.de/schueler für die Verlosung registriert hat, nimmt teil, sobald er oder sie bestätigt hat, mindestens 18 Jahre alt zu sein (im Kundenkonto oder auf koefteman.de/gewinnspiel). Unter 18 zählen die Lose erst, wenn das Einverständnis eines Elternteils am Wagen eingetragen ist.</p>
      </section>
      <section aria-labelledby="t-ohne-kauf">
        <h2 id="t-ohne-kauf" className="sch-anton">3. Teilnahme ohne Kauf</h2>
        <p>Wenn du dich auf <a href={RAFFLE_PATH}>koefteman.de/gewinnspiel</a> anmeldest, bekommst du 1 Los. Dafür musst du nichts kaufen.</p>
        <p>Für die Anmeldung legst du ein Kundenkonto bei Köfteman an oder nutzt dein vorhandenes. Du bekommst eine Teilnehmernummer. Wer automatisch mit einem Kauf teilnimmt, bekommt dieses eine Los ebenso.</p>
      </section>
      <section aria-labelledby="t-extra">
        <h2 id="t-extra" className="sch-anton">4. Extra-Lose mit Köfte im Brot</h2>
        <ul>
          <li>Jedes Köfte im Brot in einer bezahlten Online-Bestellung auf koefteman.de mit deinem Kundenkonto ist 1 Extra-Los. Das gilt auch für das Köfte im Brot in einem Menü. Bestellst du 2 Köfte im Brot, sind das 2 Extra-Lose.</li>
          <li>Es gibt keine Obergrenze: Du kannst beliebig viele Extra-Lose sammeln.</li>
          <li>Es zählen Bestellungen ab der Eröffnung deines Kundenkontos bis zum Teilnahmeschluss, auch die von vor deiner Anmeldung. Zahlst du bar, zählt die Bestellung, sobald wir sie als bezahlt gebucht haben. Wird eine Bestellung storniert oder erstattet, entfallen ihre Extra-Lose.</li>
          <li>Bestellungen am Wagen, an der Kasse oder per Telefon bringen keine Extra-Lose.</li>
          <li>Deine Lose siehst du in deinem Kundenkonto und auf koefteman.de/gewinnspiel.</li>
        </ul>
      </section>
      <section aria-labelledby="t-schluss">
        <h2 id="t-schluss" className="sch-anton">5. Teilnahmeschluss</h2>
        <p>Teilnahmeschluss ist der 05.12.2026, 17:00 Uhr.</p>
      </section>
      <section aria-labelledby="t-gewinne">
        <h2 id="t-gewinne" className="sch-anton">6. Gewinn</h2>
        <p>Zu gewinnen gibt es einen E-Scooter Segway-Ninebot E3 D.</p>
      </section>
      <section aria-labelledby="t-ziehung">
        <h2 id="t-ziehung" className="sch-anton">7. Ziehung und Benachrichtigung</h2>
        <p>Die Gewinnerin oder der Gewinner wird am 05.12.2026 nach dem Teilnahmeschluss unter allen gültigen Losen mit einem externen Zufallsgenerator gezogen.</p>
        <p>Wir benachrichtigen die Gewinnerin oder den Gewinner über die E-Mail-Adresse des Kundenkontos. Den Gewinn übergeben wir an unserem Wagen in Bad Nauheim (Am Eleonorenring 45); den Termin vereinbaren wir gemeinsam.</p>
        <p>Bei der Übergabe weist die Gewinnerin oder der Gewinner das Alter mit einem Ausweis nach. Bei Minderjährigen übergeben wir den Gewinn nur mit Einverständnis der Eltern bzw. Erziehungsberechtigten; fehlt es, ziehen wir unter den übrigen Losen neu.</p>
      </section>
      <section aria-labelledby="t-scooter">
        <h2 id="t-scooter" className="sch-anton">8. Hinweis zum E-Scooter</h2>
        <p>Einen E-Scooter darf man erst ab 14 Jahren fahren (Elektrokleinstfahrzeuge-Verordnung, eKFV).</p>
      </section>
      <section aria-labelledby="t-unabhaengig">
        <h2 id="t-unabhaengig" className="sch-anton">9. Newsletter und Schülerangebot</h2>
        <p>Der Newsletter hat mit dem Gewinnspiel nichts zu tun. Er ist freiwillig. Wer sich abmeldet, verliert keine Lose.</p>
        <p>Das Schülerangebot gilt unabhängig vom Gewinnspiel.</p>
      </section>
      <section aria-labelledby="t-tiktok">
        <h2 id="t-tiktok" className="sch-anton">10. TikTok</h2>
        <p>{RAFFLE_TIKTOK_DISCLAIMER}</p>
      </section>
      <section aria-labelledby="t-sonstiges">
        <h2 id="t-sonstiges" className="sch-anton">11. Weitere Regeln</h2>
        <p>Der Gewinn wird nicht in bar ausgezahlt.</p>
        <p>Wer falsche Angaben macht (zum Beispiel zum Alter) oder das Gewinnspiel manipuliert, kann vom Gewinnspiel ausgeschlossen werden.</p>
        <p>Wir dürfen das Gewinnspiel aus wichtigem Grund vorzeitig beenden oder ändern, etwa wenn es aus rechtlichen oder technischen Gründen nicht ordnungsgemäß durchgeführt werden kann.</p>
        <p>Der Rechtsweg ist ausgeschlossen.</p>
      </section>
      <section aria-labelledby="t-datenschutz">
        <h2 id="t-datenschutz" className="sch-anton">12. Datenschutz</h2>
        <p>Verantwortlich ist der Veranstalter (oben unter 1.).</p>
        <p>Für das Gewinnspiel speichern wir nur:</p>
        <ul>
          <li>deinen Namen und deine E-Mail-Adresse (in deinem Kundenkonto),</li>
          <li>dein Alter in Jahren aus deinem Kundenkonto und die daraus abgeleitete Altersgruppe (14–15, 16–17 oder 18 oder älter; bei älteren Konten nur die Altersgruppe, auch „16 oder älter“) mit dem Zeitpunkt der Angabe, kein Geburtsdatum,</li>
          <li>deine Teilnehmernummer, ob du automatisch mit einem Kauf teilnimmst, und wann du bestätigt hast, mindestens 18 Jahre alt zu sein,</li>
          <li>über welche Werbung du gekommen bist, wenn der Link sie nennt: nur die Kampagnen-Kürzel aus dem Link (zum Beispiel „tiktok“), keine Klick-Kennung, kein Cookie, kein Tracking-Pixel,</li>
          <li>wenn du unter 18 bist und am Wagen eingetragen wurdest: dass du unter 18 bist, den Namen des Elternteils, das Datum und wer von uns es eingetragen hat.</li>
        </ul>
        <p>Die unterschriebene Einverständniserklärung vom Wagen bewahren wir als Beleg auf und vernichten sie mit den übrigen Daten des Gewinnspiels.</p>
        <p>Deine Extra-Lose speichern wir nicht extra: Wir zählen sie aus deinen Online-Bestellungen, die ohnehin in deinem Kundenkonto stehen.</p>
        <p>Wir nutzen diese Daten nur für das Gewinnspiel: um die Lose zu zählen, das Einverständnis der Eltern festzuhalten, die Gewinnerin oder den Gewinner zu benachrichtigen und um zu zählen, wie viele Teilnehmer über welche Werbung kommen. Wir geben sie nicht an andere weiter.</p>
        <p>Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO: Die Daten sind nötig, um das Gewinnspiel durchzuführen, an dem du teilnimmst. Bei der automatischen Teilnahme mit einem Kauf ist es unser berechtigtes Interesse, unsere Kundinnen und Kunden ohne zusätzlichen Schritt am Gewinnspiel teilnehmen zu lassen (Art. 6 Abs. 1 lit. f DSGVO); dafür verwenden wir nur Daten, die ohnehin in deinem Kundenkonto stehen, und eine Teilnehmernummer. Du kannst dem jederzeit widersprechen (Art. 21 DSGVO), am einfachsten per E-Mail an <a href="mailto:info@koefteman.de">info@koefteman.de</a>. Für die Werbequelle ist es unser berechtigtes Interesse, den Erfolg unserer Werbung zu messen (Art. 6 Abs. 1 lit. f DSGVO). Das Alter in Jahren fragen wir bei jedem neuen Kundenkonto ab, um die Altersregeln für das Konto und das Gewinnspiel einzuhalten (Art. 6 Abs. 1 lit. b DSGVO).</p>
        <p>Den Ausweis bei der Gewinnübergabe sehen wir uns nur an; wir kopieren oder speichern ihn nicht.</p>
        <p>Nach der Ziehung am 05.12.2026 und der Übergabe des Gewinns löschen wir die Daten des Gewinnspiels (Teilnehmernummer, 18+-Bestätigung, Werbequelle und Einverständnis der Eltern) und vernichten die Einverständniserklärungen, spätestens am 31.01.2027.</p>
        <p>Für dein Kundenkonto gilt unsere Datenschutzerklärung. Deine Rechte (zum Beispiel Auskunft, Berichtigung, Löschung und Beschwerde bei einer Aufsichtsbehörde) und alles Weitere stehen in unserer <a href={legalPage('datenschutz').path}>Datenschutzerklärung</a>.</p>
      </section>
    </main>

    <section className="sch-foot" aria-label="Zum Gewinnspiel">
      <p className="sch-anton sch-hours">Di–So 11–20 Uhr · Mo Ruhetag</p>
      <p>Am Eleonorenring 45 · beim Fahrradladen Mensinger</p>
      <SocialLinks/>
      <a className="sch-menu-link" href={RAFFLE_PATH}>Zum Gewinnspiel</a>
    </section>
    <SiteFooter/>
  </div>;
}
