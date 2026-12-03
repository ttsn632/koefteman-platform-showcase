import { Suspense, lazy, useEffect, useState } from 'react';
import { SocialLinks, WhereToFindUs } from './SchuelerParts';
import {
  DEFAULT_RAFFLE_PUBLIC, RAFFLE_MINOR_NOTE, RAFFLE_TIKTOK_DISCLAIMER, RAFFLE_UNAVAILABLE, countdownText, loadRafflePublic, readUtm,
  type RafflePublic, type Utm,
} from './raffle';
import { RAFFLE_PRIZE, RAFFLE_PRIZE_IMAGE, RAFFLE_TERMS_PATH, RAFFLE_TITLE } from './schueler';

type Tenant = { id: string; name: string };
// Below the first screen: loaded once the first screen has loaded (it needs neither), so the heading paints early on a
// phone and nothing else competes with its pictures and fonts.
const RaffleRegistration = lazy(() => import('./RaffleRegistrationForm'));
const SiteFooter = lazy(() => import('./LegalViews').then(m => ({ default: m.SiteFooter })));

// Resolves once the first screen is there: the page's load event, the fonts and the pictures of the first screen,
// then two frames (it has been painted). At the latest after 4 seconds, so a slow picture never holds the sign-up back.
export function afterFirstScreen(): Promise<void> {
  const loaded = new Promise<void>(resolve => { if (document.readyState === 'complete') resolve(); else window.addEventListener('load', () => resolve(), { once: true }); });
  const fonts = document.fonts?.ready.then(() => undefined) ?? Promise.resolve();
  const pictures = Promise.all([...document.querySelectorAll<HTMLImageElement>('.gw-hero img')].map(img => img.decode?.().catch(() => undefined)));
  const painted = Promise.all([loaded, fonts, pictures]).then(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return Promise.race([painted, new Promise<void>(resolve => window.setTimeout(resolve, 4000))]);
}
function useFirstScreenDone(): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => { let live = true; void afterFirstScreen().then(() => { if (live) setDone(true); }); return () => { live = false; }; }, []);
  return done;
}

// The restaurant of this shop host and the raffle's public facts (deadline, open). Until they are there the page shows
// the owner's deadline, so the first screen never waits for the database. supabase undefined: still being set up
// (gewinnspielMain.tsx); null: not available.
function useRaffleShop(supabase: any): { tenant: Tenant | null | 'error'; facts: RafflePublic } {
  const [tenant, setTenant] = useState<Tenant | null | 'error'>(null);
  const [facts, setFacts] = useState<RafflePublic>(DEFAULT_RAFFLE_PUBLIC);
  useEffect(() => {
    if (supabase === undefined) return;
    if (!supabase) { setTenant('error'); return; }
    let live = true;
    void (async () => {
      try {
        const { data, error } = await supabase.from('tenants').select('id, name').eq('domain', window.location.hostname).eq('is_active', true).maybeSingle();
        if (!live) return;
        if (error || !data) { setTenant('error'); return; }
        setTenant(data);
        const loaded = await loadRafflePublic(supabase, data.id);
        if (live && loaded) setFacts(loaded);
      } catch { if (live) setTenant('error'); }
    })();
    return () => { live = false; };
  }, [supabase]);
  return { tenant, facts };
}

// "Noch 28 Tage 14:03:22", every second; after the deadline the draw date instead.
function Countdown({ closesAt }: { closesAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const left = countdownText(now, closesAt);
  return left ? <p className="gw-countdown" role="timer" aria-label="Zeit bis zum Teilnahmeschluss">{left}</p>
    : <p className="gw-countdown is-over">Teilnahmeschluss vorbei – Ziehung am 05.12.</p>;
}

// The first screen (390 x 650 px): logo, heading, the prize (no price), the countdown, the button. The same
// markup stands as static HTML in gewinnspiel.html, so it paints before any script has loaded; React replaces it with
// this (tests/gewinnspiel.test.mjs keeps both equal). Only the countdown differs: the static page names the deadline.
export function GewinnspielHero({ closesAt, open }: { closesAt: string; open: boolean }) {
  return <header className="gw-hero">
    <a href="/" aria-label="Köfteman – zur Speisekarte"><img className="gw-logo" src="/images/schueler/logo.webp" alt="Köfteman" width={720} height={124}/></a>
    <p className="gw-kicker">Gewinnspiel · Bad Nauheim</p>
    <h1 className="sch-anton gw-h1">Gewinne einen E-Scooter</h1>
    <figure className="gw-prize"><img src={RAFFLE_PRIZE_IMAGE} alt={RAFFLE_PRIZE} width={720} height={720} fetchPriority="high"/><figcaption><strong className="sch-anton">Segway-Ninebot E3 D</strong><span>E-Scooter</span></figcaption></figure>
    <Countdown closesAt={closesAt}/>
    {open && <a className="gw-cta sch-anton" href="#mitmachen">Gratis-Los sichern</a>}
    <p className="gw-sub">Ab 18 · ohne Kauf · für alle in Bad Nauheim</p>
  </header>;
}

// koefteman.de/gewinnspiel (docs/GEWINNSPIEL.md), the page of the TikTok ads: the raffle for everyone from 18, made for
// a phone (390 px, also in TikTok's own browser). The first screen holds the prize, the countdown to 05.12.2026 17:00
// and the button to the sign-up further down. No tracking: the advertising source is read from the address only
// (raffle.ts); nothing else is loaded for this page.
export default function GewinnspielPage({ supabase }: { supabase: any }) {
  const [utm] = useState<Utm>(() => readUtm(typeof window === 'undefined' ? '' : window.location.search));
  const { tenant, facts } = useRaffleShop(supabase);
  const loaded = useFirstScreenDone();
  const open = facts.open && Date.parse(facts.closesAt) > Date.now();
  useEffect(() => { document.title = RAFFLE_TITLE; }, []);
  return <div className="schueler gewinnspiel">
    <main className="sch-main">
      <GewinnspielHero closesAt={facts.closesAt} open={open}/>

      <section className="sch-steps" aria-labelledby="gw-steps-title">
        <h2 id="gw-steps-title" className="sch-anton sch-section-title">So geht's</h2>
        <ol>
          <li><span className="sch-num sch-anton" aria-hidden="true">1</span><div><strong>Anmelden = 1 Los gratis.</strong><span>Ohne Kauf. <a href="#mitmachen">Hier unten</a>, mit deinem Kundenkonto.</span></div></li>
          <li><span className="sch-num sch-anton" aria-hidden="true">2</span><div><strong>Jedes Köfte im Brot = 1 Los, automatisch.</strong><span>In jeder bezahlten Online-Bestellung auf koefteman.de mit deinem Kundenkonto, auch im Menü. Ohne Obergrenze. Ab 18 bist du damit automatisch dabei, auch ohne Anmeldung hier.</span></div></li>
          <li><span className="sch-num sch-anton" aria-hidden="true">3</span><div><strong>Ziehung am 05.12.</strong><span>Der E-Scooter wird am Wagen übergeben.</span></div></li>
        </ol>
      </section>

      <p className="gw-minor" role="note">{RAFFLE_MINOR_NOTE}</p>

      <div className="sch-visit">
        <section id="mitmachen" className="sch-register" aria-labelledby="gw-register-title">
          <h2 id="gw-register-title" className="sch-anton sch-section-title">Gratis-Los sichern</h2>
          {tenant === 'error' ? <p className="sch-reg-fallback">{RAFFLE_UNAVAILABLE}</p>
            : !tenant || !loaded ? <p className="sch-reg-fallback">Wird geladen …</p>
            : <Suspense fallback={<p className="sch-reg-fallback">Wird geladen …</p>}><RaffleRegistration supabase={supabase} tenant={tenant} facts={{ ...facts, open }} utm={utm}/></Suspense>}
        </section>
        <WhereToFindUs/>
      </div>

      <div className="sch-fine">
        <p>Teilnahme ab 18 ohne Kauf durch Anmeldung auf koefteman.de/gewinnspiel (1 Los), für alle in Bad Nauheim, ohne Wohnort-Nachweis. Jedes Köfte im Brot (auch im Menü) in einer bezahlten Online-Bestellung mit dem Kundenkonto seit Kontoeröffnung = 1 weiteres Los, ohne Obergrenze; ab 18 nimmt das Konto damit automatisch teil (Widerspruch per E-Mail an info@koefteman.de). Altersnachweis per Ausweis bei der Gewinnübergabe. Unter 18 nur nach Verifizierung am Wagen mit einem Elternteil (Einverständniserklärung); unter 14 keine Teilnahme. Teilnahmeschluss 05.12.2026, 17 Uhr. Ziehung 05.12.2026. Keine Barauszahlung. Veranstalter: Köfteman, Am Eleonorenring 45. <a href={RAFFLE_TERMS_PATH}>Teilnahmebedingungen &amp; Datenschutz: koefteman.de/teilnahme</a></p>
        <p className="gw-disclaimer">{RAFFLE_TIKTOK_DISCLAIMER}</p>
      </div>
    </main>

    <section className="sch-foot" aria-label="Öffnungszeiten und Adresse">
      <p className="sch-anton sch-hours">Di–So 11–20 Uhr · Mo Ruhetag</p>
      <p>Am Eleonorenring 45 · beim Fahrradladen Mensinger</p>
      <SocialLinks/>
      <a className="sch-menu-link" href="/">Zur Speisekarte</a>
    </section>
    {loaded && <Suspense fallback={null}><SiteFooter/></Suspense>}
  </div>;
}
