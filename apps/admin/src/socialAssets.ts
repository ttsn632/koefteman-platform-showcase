// Marketing → Werbemittel → Social Media (docs/WERBEMITTEL.md, "Social Media"): the images for setting up the restaurant's
// Instagram, Facebook and TikTok accounts, in the folder "assets" with the folders insta, facebook and tiktok. Every image
// is drawn in the browser from the restaurant's own logo (Einstellungen › Logo) on paper beige (#fbf1dc): the profile
// pictures with only the figure of the logo, the Facebook cover with the complete logo, the post and story templates as
// the empty frame of an ad asset (ink border, logo top left) with free paper for the content. Nothing is drawn or made
// up besides the logo, nothing is stored and nothing is posted.
import {
  AD_BACKGROUND, composeAdFrame, formatSafeArea, type Scene,
} from './menuBannerCompose';

export const SOCIAL_ROOT = 'assets';
export type SocialFolder = 'insta' | 'facebook' | 'tiktok';
export const SOCIAL_FOLDERS: { folder: SocialFolder; label: string }[] = [
  { folder: 'insta', label: 'Instagram' }, { folder: 'facebook', label: 'Facebook' }, { folder: 'tiktok', label: 'TikTok' },
];
export type SocialKind = 'profile' | 'post' | 'story' | 'cover';
export type SocialAsset = { folder: SocialFolder; kind: SocialKind; path: string; width: number; height: number; label: string; short: string };
const asset = (folder: SocialFolder, kind: SocialKind, name: string, width: number, height: number, label: string, short: string): SocialAsset =>
  ({ folder, kind, path: `${folder}/${name}_${width}x${height}.png`, width, height, label, short });
// The seven images in the order of the page and the ZIP; path: inside the folder "assets".
export const SOCIAL_ASSETS: SocialAsset[] = [
  asset('insta', 'profile', 'profilbild', 1080, 1080, 'Instagram Profilbild (die Figur, rund zugeschnitten)', 'Profilbild'),
  asset('insta', 'post', 'post-vorlage', 1080, 1350, 'Instagram Post-Vorlage hochkant 4:5', 'Post-Vorlage 4:5'),
  asset('insta', 'story', 'story-vorlage', 1080, 1920, 'Instagram Story-/Reel-Vorlage 9:16', 'Story-Vorlage 9:16'),
  asset('facebook', 'profile', 'profilbild', 1080, 1080, 'Facebook Profilbild (die Figur, rund zugeschnitten)', 'Profilbild'),
  asset('facebook', 'cover', 'titelbild', 1640, 624, 'Facebook Titelbild mit dem kompletten Logo', 'Titelbild'),
  asset('tiktok', 'profile', 'profilbild', 1080, 1080, 'TikTok Profilbild (die Figur, rund zugeschnitten)', 'Profilbild'),
  asset('tiktok', 'story', 'video-cover', 1080, 1920, 'TikTok Video-Cover / Story 9:16', 'Video-Cover 9:16'),
];

// Facebook shows the cover at 1640 x 624 on a computer and cuts the sides on a phone: the logo stays in the middle
// 1175 px (MOBILE_COVER) and in the middle 80 % of that.
export const MOBILE_COVER = 1175;
// The area of an image that the platform always shows (px from each edge), or null when it shows the whole image.
// round: the profile pictures are cut to a circle.
export type SocialZone = { top: number; right: number; bottom: number; left: number; round?: boolean };
export function socialZone(a: SocialAsset): SocialZone | null {
  if (a.kind === 'profile') return { top: 0, right: 0, bottom: 0, left: 0, round: true };
  if (a.kind === 'cover') { const side = (a.width - MOBILE_COVER) / 2; return { top: 0, right: side, bottom: 0, left: side }; }
  if (a.kind === 'story') { const s = formatSafeArea('story'); return { top: s.y, right: a.width - s.x - s.w, bottom: a.height - s.y - s.h, left: s.x }; }
  return null;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const ok = (v: number | null | undefined): v is number => !!v && Number.isFinite(v) && v > 0;
// The share of the circle's diameter the figure's box may take on its diagonal, so the round cut never touches it.
export const PROFILE_DIAGONAL = 0.8;
// The scene of one image. logoAspect: width / height of the restaurant's logo; markAspect: of its figure (logoFigure),
// null when the logo has none: the profile pictures then show the complete logo, also inside the circle.
export function composeSocialAsset(a: SocialAsset, sizes: { logoAspect?: number | null; markAspect?: number | null }): Scene {
  const { width, height } = a;
  if (!ok(sizes.logoAspect)) throw new Error('Für die Social-Media-Bilder fehlt das Logo des Betriebs (Einstellungen › Logo).');
  if (a.kind === 'post') return composeAdFrame('metaPortrait', sizes.logoAspect, { width, height });
  if (a.kind === 'story') return composeAdFrame('story', sizes.logoAspect, { width, height });
  const background = { op: 'rect' as const, x: 0, y: 0, w: width, h: height, fill: AD_BACKGROUND };
  if (a.kind === 'cover') {
    const aspect = sizes.logoAspect, boxW = MOBILE_COVER * 0.8, boxH = height * 0.6;
    const w = Math.min(boxW, boxH * aspect), h = w / aspect;
    return { width, height, ops: [background, { op: 'logo', x: r2((width - w) / 2), y: r2((height - h) / 2), w: r2(w), h: r2(h) }] };
  }
  // Profile: the figure (or the complete logo) centred; the diagonal of its box at most PROFILE_DIAGONAL of the circle.
  const mark = ok(sizes.markAspect), aspect = mark ? sizes.markAspect! : sizes.logoAspect;
  const d = Math.min(width, height) * PROFILE_DIAGONAL, h = d / Math.sqrt(aspect * aspect + 1), w = h * aspect;
  return { width, height, ops: [background, { op: mark ? 'mark' : 'logo', x: r2((width - w) / 2), y: r2((height - h) / 2), w: r2(w), h: r2(h) }] };
}

// ---------------------------------------------------------------------------------------------
// The figure of the logo (the profile pictures)
// ---------------------------------------------------------------------------------------------
// A logo like Köfteman's is a figure at the left followed by the lettering, in one image. The figure is found in the
// logo's own pixels, nothing is drawn: the visible pixels (alpha above threshold) as 8-connected parts, the parts grouped
// into columns that overlap left to right (so no other part reaches into the first group's columns); the first group is
// the figure when there is lettering beside it, it is clearly taller than the lettering (at least 1.15 times), at most
// 45 % of the logo's width and about square (width / height between 0.5 and 2). Returns its box in px of the image, or
// null (no figure: a pure wordmark, a figure above the lettering, an empty image). The page shows the result before
// any download.
export type Box = { x: number; y: number; w: number; h: number };
export function logoFigure(alpha: ArrayLike<number>, width: number, height: number, threshold = 24): Box | null {
  if (!(width > 0 && height > 0) || alpha.length < width * height) return null;
  const label = new Int32Array(width * height).fill(-1), parts: { x0: number; x1: number; y0: number; y1: number }[] = [];
  const stack: number[] = [];
  for (let i = 0; i < width * height; i++) {
    if (label[i] >= 0 || alpha[i] <= threshold) continue;
    const id = parts.length, part = { x0: width, x1: -1, y0: height, y1: -1 };
    label[i] = id; stack.push(i);
    while (stack.length) {
      const j = stack.pop()!, x = j % width, y = (j - x) / width;
      if (x < part.x0) part.x0 = x; if (x > part.x1) part.x1 = x; if (y < part.y0) part.y0 = y; if (y > part.y1) part.y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= width || Y >= height) continue;
        const k = Y * width + X;
        if (label[k] < 0 && alpha[k] > threshold) { label[k] = id; stack.push(k); }
      }
    }
    parts.push(part);
  }
  if (parts.length < 2) return null;
  parts.sort((a, b) => a.x0 - b.x0);
  const groups: { x0: number; x1: number; y0: number; y1: number }[] = [];
  for (const p of parts) {
    const g = groups[groups.length - 1];
    if (g && p.x0 <= g.x1) { g.x1 = Math.max(g.x1, p.x1); g.y0 = Math.min(g.y0, p.y0); g.y1 = Math.max(g.y1, p.y1); }
    else groups.push({ ...p });
  }
  if (groups.length < 2) return null;
  const [figure, ...rest] = groups;
  const all = { x0: figure.x0, x1: Math.max(...groups.map(g => g.x1)) };
  const restTop = Math.min(...rest.map(g => g.y0)), restBottom = Math.max(...rest.map(g => g.y1));
  const w = figure.x1 - figure.x0 + 1, h = figure.y1 - figure.y0 + 1;
  if (w > (all.x1 - all.x0 + 1) * 0.45 || h < (restBottom - restTop + 1) * 1.15 || w / h < 0.5 || w / h > 2) return null;
  return { x: figure.x0, y: figure.y0, w, h };
}

// The figure of a loaded logo as its own image (a canvas with the logo's pixels inside the figure's box), or null. The
// logo is read at its own size (an SVG without a usable size at 1200 px wide), so nothing is blurred before the search.
export type LogoMark = { image: HTMLCanvasElement; aspect: number };
export function loadLogoMark(logo: CanvasImageSource & { width: number; height: number }, aspect: number,
  make: (w: number, h: number) => HTMLCanvasElement = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h })): LogoMark | null {
  if (!ok(aspect)) return null;
  let w = Math.round(logo.width), h = Math.round(w / aspect);
  if (!(w >= 600 && h > 0)) { w = 1200; h = Math.round(w / aspect); }
  if (w * h > 4_000_000) return null;
  const canvas = make(w, h), ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(logo, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data, alpha = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) alpha[i] = data[i * 4 + 3];
  const box = logoFigure(alpha, w, h);
  if (!box) return null;
  const out = make(box.w, box.h), octx = out.getContext('2d');
  if (!octx) return null;
  octx.putImageData(ctx.getImageData(box.x, box.y, box.w, box.h), 0, 0);
  return { image: out, aspect: box.w / box.h };
}

// ---------------------------------------------------------------------------------------------
// The ZIP: Social-Media_assets.zip with assets/LIESMICH.txt and the three folders
// ---------------------------------------------------------------------------------------------
export const SOCIAL_ZIP = 'Social-Media_assets.zip';
const px = (v: number) => `${Math.round(v)} px`;
export function socialZoneText(a: SocialAsset): string {
  const z = socialZone(a);
  if (!z) return '';
  if (z.round) return 'rund zugeschnitten, die Figur mit Abstand zum Kreis';
  if (a.kind === 'cover') return `Logo in den mittleren ${MOBILE_COVER} px (Handy schneidet links und rechts ${px(z.left)} ab)`;
  return `Inhalt frei von: oben ${px(z.top)}, unten ${px(z.bottom)}, links ${px(z.left)}, rechts ${px(z.right)}`;
}
export function socialLiesmich(business: string, hasMark: boolean): string {
  const width = Math.max(...SOCIAL_ASSETS.map(a => a.path.length)) + 2;
  return [
    `Social Media – ${business || 'Betrieb'}`,
    'Aus dem Admin (Marketing → Werbemittel → Social Media). Alles auf Papier-Beige (#fbf1dc), nur mit dem Logo des Betriebs',
    '(Einstellungen › Logo); nichts ist dazugezeichnet. Nichts wird automatisch gepostet: die Bilder lädst du selbst hoch.',
    '',
    'Inhalt',
    ...SOCIAL_ASSETS.map(a => {
      const zone = socialZoneText(a);
      return `  ${a.path.padEnd(width)}${a.label}, ${a.width} × ${a.height} px${zone ? ` (${zone})` : ''}`;
    }),
    '',
    hasMark ? 'Profilbilder: die Figur aus dem Logo. Sie stammt aus dem Bild des Logos; für ein schärferes Profilbild ein größeres Logo hochladen.'
      : 'Profilbilder: im Logo ist keine eigene Figur zu erkennen, darum steht dort das ganze Logo.',
    'Post- und Story-Vorlagen: Logo oben links wie bei den Werbebildern, der Rest ist frei für Fotos und Text.',
    'Stories, Reels, TikTok: unten 35 % und rechts die Bedienelemente der App, dort nur Hintergrund.',
    '',
  ].join('\n');
}
