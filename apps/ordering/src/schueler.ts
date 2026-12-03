// Köfteman's student offer (docs/SCHUELERANGEBOT.md): koefteman.de/schueler, the address of the QR code on the student
// flyer; the raffle for everyone from 18 at /gewinnspiel (docs/GEWINNSPIEL.md) and its terms at /teilnahme. All are
// Köfteman's own (prices, address, raffle), so they exist only on Köfteman's shop hosts; on other businesses' domains
// these paths stay the shop's start page, as before.
export const STUDENT_OFFER_PATH = '/schueler';

// Köfteman's shop, its staging shop and local development (docs/CLOUDFLARE_DEPLOYMENT.md, docs/STAGING.md).
const HOSTS = new Set(['koefteman.de', 'www.koefteman.de', 'test-bestellen.koefteman.example', 'localhost', '127.0.0.1']);
export const isStudentOfferHost = (hostname: string) => HOSTS.has(hostname.toLowerCase());

const normalized = (pathname: string) => {
  let path = pathname;
  try { path = decodeURIComponent(pathname); } catch { /* a broken escape is no student path */ }
  return path.normalize('NFC').replace(/\/+$/, '').toLowerCase();
};

// 'page' on /schueler, 'redirect' on the spellings with umlaut (/schüler, /sch%C3%BCler) that lead to it, null otherwise.
export function studentOfferRoute(pathname: string, hostname: string): 'page' | 'redirect' | null {
  if (!isStudentOfferHost(hostname)) return null;
  const path = normalized(pathname);
  if (path === STUDENT_OFFER_PATH) return 'page';
  if (path === '/schüler') return 'redirect';
  return null;
}

// The raffle's terms of participation (TeilnahmePage.tsx), linked from /schueler, /gewinnspiel and the shop footer.
export const RAFFLE_TERMS_PATH = '/teilnahme';
export const isRaffleTermsRoute = (pathname: string, hostname: string) => isStudentOfferHost(hostname) && normalized(pathname) === RAFFLE_TERMS_PATH;

// The raffle's landing page for everyone from 18 (GewinnspielPage.tsx, docs/GEWINNSPIEL.md), the address of the ads.
export const RAFFLE_PATH = '/gewinnspiel';
export const isRafflePath = (pathname: string) => normalized(pathname) === RAFFLE_PATH;
export const isRaffleRoute = (pathname: string, hostname: string) => isStudentOfferHost(hostname) && isRafflePath(pathname);

// The photo of the food truck on /schueler ("Hier findest du uns"). The owner sends it later: put the file at this path
// under apps/ordering/public and the page shows it; while it is missing the page shows the text without an image.
export const FOOD_TRUCK_PHOTO = '/images/schueler/wagen.webp';

// Köfteman's social channels, as on the flyer's foot.
export const SOCIAL_LINKS = [
  { label: 'Instagram', handle: '@koefteman_', href: 'https://www.instagram.com/koefteman_/' },
  { label: 'TikTok', handle: '@koefteman2', href: 'https://www.tiktok.com/@koefteman2' },
] as const;

export const STUDENT_OFFER_TITLE = 'Schülerangebot – Köfteman';
// No prices here: the page shows them only while the student offer is live in the shop (raffle_public_v1).
export const STUDENT_OFFER_DESCRIPTION = 'Köftebrötchen mit Getränk für Schülerinnen und Schüler, Mo–Fr 12–14 Uhr am Eleonorenring 45, kein Schülerausweis nötig. Dazu das Gewinnspiel ab 18: ein Segway-Ninebot E3 D E-Scooter.';
export const RAFFLE_TERMS_TITLE = 'Teilnahmebedingungen Gewinnspiel – Köfteman';
export const STUDENT_OFFER_IMAGE = '/images/schueler/teilen.jpg';
export const RAFFLE_TITLE = 'Gewinnspiel: Segway-Ninebot E3 D E-Scooter – Köfteman Bad Nauheim';
export const RAFFLE_DESCRIPTION = 'Gratis-Los sichern: ohne Kauf, ab 18, für alle in Bad Nauheim. Jedes Köfte im Brot in einer bezahlten Online-Bestellung bringt ein Extra-Los, auch im Menü, ohne Obergrenze. Teilnahmeschluss 05.12.2026, 17 Uhr.';
export const RAFFLE_IMAGE = '/images/gewinnspiel/teilen.jpg';
// The prize: a Segway-Ninebot E3 D E-Scooter (owner, 20.11.2026; shown without a price). The picture of the first screen;
// the Worker asks the browser to load it at once (link preload).
export const RAFFLE_PRIZE = 'Segway-Ninebot E3 D E-Scooter';
export const RAFFLE_PRIZE_IMAGE = '/images/schueler/segway-ninebot-e3-d.webp';
export const RAFFLE_PRIZE_IMAGES = [RAFFLE_PRIZE_IMAGE] as const;
// The entry deadline (student_raffle_closes_at, 05.12.2026 17:00 Berlin) until the database answers.
export const RAFFLE_CLOSES_AT = '2026-12-05T16:00:00Z';

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

type PageMeta = { path: string; title: string; description: string; image: string; preload?: readonly string[] };

// The shop's index.html with the page's own title, description and link preview. The page renders in the browser, but
// messengers read only the HTML, so the Worker puts these into the HTML of /schueler and /gewinnspiel (worker.ts).
function withPageMeta(html: string, origin: string, page: PageMeta): string {
  const url = `${origin}${page.path}`;
  const tags = [
    `<title>${escapeHtml(page.title)}</title>`,
    `<meta name="description" content="${escapeHtml(page.description)}" />`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(page.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(page.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(url)}" />`,
    `<meta property="og:image" content="${escapeHtml(origin + page.image)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    ...(page.preload ?? []).map(src => `<link rel="preload" as="image" href="${escapeHtml(src)}" fetchpriority="high" />`),
  ].join('');
  return /<title>[^<]*<\/title>/.test(html) ? html.replace(/<title>[^<]*<\/title>/, () => tags) : html.replace('</head>', () => `${tags}</head>`);
}
export const withStudentOfferMeta = (html: string, origin: string) => withPageMeta(html, origin,
  { path: STUDENT_OFFER_PATH, title: STUDENT_OFFER_TITLE, description: STUDENT_OFFER_DESCRIPTION, image: STUDENT_OFFER_IMAGE });
export const withRaffleMeta = (html: string, origin: string) => withPageMeta(html, origin,
  { path: RAFFLE_PATH, title: RAFFLE_TITLE, description: RAFFLE_DESCRIPTION, image: RAFFLE_IMAGE, preload: RAFFLE_PRIZE_IMAGES });
