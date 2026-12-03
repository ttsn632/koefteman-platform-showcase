// The fixed prompt of the banner image (docs/MENU_BANNER.md "KI-Bild"), approved by the owner on 04.11.2026 as
// "banner-photo v1". OpenAI draws only the image area of a "Coupon Foto" banner; logo, texts, price circle and colour are
// the platform's drawing. The text is never edited in place: a change is a new version next to the old ones, so every
// stored image (menu_banner_photos.prompt_version / prompt_sha256) names the exact text it came from. The test
// packages/agents/tests/banner-photo-prompt.test.mjs pins each text and its sha256, so an edit fails until it is a new
// version. The prompt is never editable in the admin.
//
// What varies per image: the attached product photos (1-4, in the order the owner chose: main, side, drink, extra), the
// menu name and the product names ({{menu_name}}, {{item_list}}). Nothing else: no prices, no logo, no customer data.
// banner-photo-v1.1 is v1 plus one line, used only when an approved earlier image of the restaurant is attached last as
// the style anchor.

export const BANNER_PHOTO_PROMPT_V1 = `[banner-photo v1 · fixed block · never edited in place, a change is v2]
Create ONE product photo for a restaurant menu banner, using only the attached reference photos.

The reference photos show the real products of this restaurant. Reproduce exactly these products: the same bread, meat, toppings, sauces, fries, cups and packaging, with the same colours and portion sizes. Do not invent, add or remove food, garnish, sauces, props, packaging or brand marks.

Arrangement (always the same):
- Reference 1 is the main product: in front, slightly left of the group's centre, the largest item, seen in three-quarter view.
- Reference 2 (side dish, if attached): behind the main product on the right, about 70 % of its height.
- Reference 3 (drink, if attached): behind the main product on the left, upright, about 80 % of its height.
- Reference 4 (extra, if attached): small, in front on the right.
- The items overlap slightly and stand on one shared, invisible ground plane.
- The group fills the lower right two thirds of the image. The upper left quarter of the image stays completely empty.
- With fewer references, keep the same positions for the items that exist and leave the other positions empty.

Camera and light (always the same):
- Camera 30 degrees above the table, natural 50 mm lens look, every item in sharp focus, no background blur.
- Soft studio key light from the upper left, gentle fill light from the right, a soft contact shadow directly under the items and nowhere else.
- Natural, appetising colours with a light gloss on sauces and meat; no filters, no vignette, no colour cast.

Output:
- Fully transparent background: no table, no surface, no backdrop, no room, no plate unless the product is served on that plate in its reference photo.
- No text, letters, numbers, logos, price tags, labels or stickers anywhere in the image.
- Photorealistic food photography. Not an illustration, not a 3D render, not a collage.

Menu, for orientation only (never write it into the image): {{menu_name}}. Items: {{item_list}}.
`;

// The line of the style anchor (report of 04.11.2026, section 5.2): appended to v1 when the approved image is attached last.
export const BANNER_PHOTO_ANCHOR_LINE = 'The last attached image is an approved earlier result: match its camera angle, light, scale and shadow exactly, but show only the products of references 1–4.';

export type BannerPromptVersion = 'banner-photo-v1' | 'banner-photo-v1.1';
export type BannerPrompt = { version: BannerPromptVersion; text: string; sha256: string };
// Every version ever used, with the sha256 of its text (UTF-8, placeholders unfilled). Never remove or change an entry.
export const BANNER_PHOTO_PROMPTS: Record<BannerPromptVersion, BannerPrompt> = {
  'banner-photo-v1': { version: 'banner-photo-v1', text: BANNER_PHOTO_PROMPT_V1,
    sha256: '8a9d345bbd3e31aa4a9cd338be769b3ed999da5c512209b0d55e60f269edcfb1' },
  'banner-photo-v1.1': { version: 'banner-photo-v1.1', text: `${BANNER_PHOTO_PROMPT_V1}${BANNER_PHOTO_ANCHOR_LINE}\n`,
    sha256: '090ad965f9b007dff9392f74a774308a7c81d58264be0b2e92fc2468d11e45ca' },
};
// The version for a call: v1, or v1.1 when a style anchor is attached.
export const bannerPromptFor = (withAnchor: boolean): BannerPrompt => BANNER_PHOTO_PROMPTS[withAnchor ? 'banner-photo-v1.1' : 'banner-photo-v1'];

export const MAX_PROMPT_NAME = 80;
// A name as it may stand in the prompt: one line, no braces (so it can never open a placeholder), at most 80 characters.
export function promptName(value: string): string {
  const clean = value.normalize('NFC').replace(/[\u0000-\u001f\u007f{}]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > MAX_PROMPT_NAME ? `${clean.slice(0, MAX_PROMPT_NAME - 1).trimEnd()}…` : clean;
}
// The text sent to OpenAI: the version's text with the menu name and the product names (in reference order) filled in.
export function fillBannerPrompt(prompt: BannerPrompt, menuName: string, itemNames: readonly string[]): string {
  const menu = promptName(menuName) || 'Menu', items = itemNames.map(promptName).filter(Boolean).join(', ') || menu;
  return prompt.text.replace('{{menu_name}}', () => menu).replace('{{item_list}}', () => items);
}
