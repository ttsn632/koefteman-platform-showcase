import { useEffect, useState } from 'react';
import { SiteFooter } from './LegalViews';
import { ServicePills } from './ServicePills';
import { loadRafflePublic } from './raffle';
import { RAFFLE_PATH, RAFFLE_PRIZE, RAFFLE_PRIZE_IMAGE, RAFFLE_TERMS_PATH, STUDENT_OFFER_TITLE } from './schueler';
import { SocialLinks, WhereToFindUs } from './SchuelerParts';
import StudentRegistration from './StudentRegistrationForm';

export { SocialLinks, WhereToFindUs };

const IMG = '/images/schueler';
// The drinks of the flyer, in its order; the wide packs get more room.
const DRINKS: { file: string; size?: 'wide' | 'wider' }[] = [
  { file: 'getraenk-1.webp' }, { file: 'getraenk-2.webp' }, { file: 'getraenk-4.webp' }, { file: 'getraenk-5.webp', size: 'wider' }, { file: 'getraenk-3.webp', size: 'wide' },
];

// Whether the student offer is live in the shop (a student offer product listed and not "Bald verfügbar",
// raffle_public_v1): null while unknown, then true or false.
function useStudentOfferLive(supabase: any): boolean | null {
  const [live, setLive] = useState<boolean | null>(null);
  useEffect(() => {
    if (!supabase) { setLive(false); return; }
    let active = true;
    void (async () => {
      try {
        const { data: tenant, error } = await supabase.from('tenants').select('id').eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
        const facts = !error && tenant ? await loadRafflePublic(supabase, tenant.id) : null;
        if (active) setLive(facts?.studentOfferLive === true);
      } catch { if (active) setLive(false); }
    })();
    return () => { active = false; };
  }, [supabase]);
  return live;
}

// koefteman.de/schueler (docs/SCHUELERANGEBOT.md): the student flyer as a web page. The prices 5 €/7 € show only while
// the student offer is live in the shop (otherwise "Startet bald"); prices and times are text only, the shop's prices
// and the till are not touched. The raffle is /gewinnspiel now, for everyone from 18 (docs/GEWINNSPIEL.md): this page
// points there. The registration (StudentRegistration.tsx) sets the student mark only.
export default function SchuelerPage({ supabase }: { supabase: any }) {
  useEffect(() => { document.title = STUDENT_OFFER_TITLE; }, []);
  const offerLive = useStudentOfferLive(supabase);
  return <div className="schueler">
    <main className="sch-main">
    {/* Desktop: the front and the red deal block side by side (schueler.css); on a phone they stack as before. */}
    <div className="sch-top">
    <header className="sch-front">
      <a href="/" aria-label="Köfteman – zur Speisekarte"><img className="sch-logo" src={`${IMG}/logo.webp`} alt="Köfteman" width={720} height={124}/></a>
      <img className="sch-hero" src={`${IMG}/koeftebroetchen.webp`} alt="Köftebrötchen mit Köfte, Salat, Tomate und Zwiebeln" width={960} height={720}/>
      <h1 className="sch-anton sch-h1">Köftebrötchen</h1>
      <p className="sch-tag">Frisch vom Grill – mit Saucen &amp; Toppings nach Wahl</p>
      <div className="sch-drinks">
        <p className="sch-plus">+ Getränk<br/>deiner Wahl</p>
        <div className="sch-drink-row" role="img" aria-label="Getränke zur Auswahl, zum Beispiel Cola, Fanta, Uludağ, Durstlöscher und Ayran">
          {DRINKS.map(drink => <img key={drink.file} className={drink.size ? `sch-${drink.size}` : undefined} src={`${IMG}/${drink.file}`} alt="" width={360} height={360}/>)}
        </div>
      </div>
      <ServicePills/>
    </header>

      <section className="sch-deal" aria-labelledby="sch-deal-title" aria-busy={offerLive === null}>
        <h2 id="sch-deal-title" className="sch-anton sch-deal-title">Schülerangebot</h2>
        {offerLive === false ? <p className="sch-anton sch-soon-deal">Startet bald</p> : <>
          <div className="sch-prices" hidden={offerLive === null}>
            <div><span className="sch-label">Köftebrötchen</span><span className="sch-anton sch-price">5 €</span></div>
            <div><span className="sch-label">+ Getränk</span><span className="sch-anton sch-price">7 €</span></div>
          </div>
          <p className="sch-anton sch-when">Mo–Fr · 12–14 Uhr</p>
          <p className="sch-small">Getränke mit Pfand zzgl. 0,25 € Pfand</p>
        </>}
        <p className="sch-badge">Kein Schülerausweis nötig</p>
      </section>
    </div>

      <section className="sch-win" aria-labelledby="sch-win-title">
        <p className="sch-kicker">Gewinnspiel</p>
        <h2 id="sch-win-title" className="sch-anton sch-win-title">Gewinne einen <span className="sch-nowrap">E-Scooter</span> – ab 18</h2>
        <p className="sch-win-sub">Für alle ab 18 in Bad Nauheim, ohne Kauf. Jedes Köfte im Brot in einer bezahlten Online-Bestellung bringt ein Extra-Los, auch im Menü, ohne Obergrenze. Teilnahmeschluss 05.12.2026, 17 Uhr.</p>
        <div className="sch-prizes">
          <div><img src={RAFFLE_PRIZE_IMAGE} alt={RAFFLE_PRIZE} width={720} height={720}/><strong className="sch-anton">Segway-Ninebot E3 D</strong><span>E-Scooter</span></div>
        </div>
        <a className="sch-win-cta sch-anton" href={RAFFLE_PATH}>Gratis-Los sichern</a>
      </section>

      {/* Desktop: registration and the food truck side by side (schueler.css). */}
      <div className="sch-visit">
      <section id="registrieren" className="sch-register" aria-labelledby="sch-register-title">
        <h2 id="sch-register-title" className="sch-anton sch-section-title">Schülerangebot freischalten</h2>
        <p className="sch-age">Ab 14. Mit deinem Kundenkonto, kein Schülerausweis nötig.</p>
        <StudentRegistration supabase={supabase}/>
      </section>

      <WhereToFindUs/>
      </div>

      <section className="sch-stamp" aria-labelledby="sch-stamp-title">
        <h2 id="sch-stamp-title" className="sch-anton">Stempeln &amp; gratis essen</h2>
        <div className="sch-dots" role="img" aria-label="10 Stempel, der 10. ist gratis">
          {Array.from({ length: 9 }, (_, index) => <i key={index}/>)}<i className="sch-free sch-anton">Gratis</i>
        </div>
        <p>1 Stempel pro Online-Bestellung · das 10. gratis</p>
        <p>Deine Stempel kommen automatisch in dein Kundenkonto. Keine Papierkarte nötig.</p>
      </section>

      <p className="sch-fine">Das Schülerangebot gilt unabhängig vom Gewinnspiel. Gewinnspiel ab 18 ohne Kauf auf koefteman.de/gewinnspiel, Teilnahmeschluss 05.12.2026, 17 Uhr, Ziehung 05.12.2026. Veranstalter: Köfteman, Am Eleonorenring 45. <a href={RAFFLE_TERMS_PATH}>Teilnahmebedingungen &amp; Datenschutz: koefteman.de/teilnahme</a></p>
    </main>

    <section className="sch-foot" aria-label="Öffnungszeiten und Adresse">
      <p className="sch-anton sch-hours">Di–So 11–20 Uhr · Mo Ruhetag</p>
      <p>Am Eleonorenring 45 · beim Fahrradladen Mensinger</p>
      <SocialLinks/>
      <a className="sch-menu-link" href="/">Zur Speisekarte</a>
    </section>
    <SiteFooter/>
  </div>;
}
