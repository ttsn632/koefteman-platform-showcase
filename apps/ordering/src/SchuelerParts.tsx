import { Fragment, useState } from 'react';
import { FOOD_TRUCK_PHOTO, SOCIAL_LINKS } from './schueler';

// Blocks of the flyer pages (/schueler, /gewinnspiel, /teilnahme), in their own module so /gewinnspiel's first screen
// loads without the student registration.

// "Instagram @koefteman_ · TikTok @koefteman2" from the flyer's foot, as links (also on /teilnahme).
export function SocialLinks() {
  return <p className="sch-social">{SOCIAL_LINKS.map((link, index) => <Fragment key={link.href}>{index > 0 && '\u00a0· '}<a href={link.href} target="_blank" rel="noopener noreferrer">{link.label} {link.handle}</a></Fragment>)}</p>;
}

// "Hier findest du uns": the food truck, its address and times. The photo shows only once its file exists and loads
// (FOOD_TRUCK_PHOTO); until then the image stays hidden and the text stands alone, never a broken image or a placeholder.
export function WhereToFindUs() {
  const [photo, setPhoto] = useState(false);
  return <section className="sch-where" aria-labelledby="sch-where-title">
    <h2 id="sch-where-title" className="sch-anton sch-section-title">Hier findest du uns</h2>
    <img className="sch-truck" src={FOOD_TRUCK_PHOTO} alt="Der Köfteman-Wagen am Eleonorenring 45" hidden={!photo} onLoad={() => setPhoto(true)} onError={() => setPhoto(false)}/>
    <p className="sch-where-address"><strong>Am Eleonorenring 45</strong><br/>beim Fahrradladen Mensinger</p>
    <div className="sch-where-times">
      <p><span>Schülerangebot</span><strong>Mo–Fr 12–14 Uhr</strong></p>
      <p><span>Geöffnet</span><strong>Di–So 11–20 Uhr · Mo Ruhetag</strong></p>
    </div>
  </section>;
}
