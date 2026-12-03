// TV-Speisekarte (docs/TV_SPEISEKARTE.md): its addresses and web app manifest, for the page and the Worker (kitchenHost.ts)
// alike; the page's rules are in menuBoardModel.ts.
export const MENU_BOARD_PATH = '/tv';
export const MENU_BOARD_MANIFEST_PATH = '/tv.webmanifest';

// The web app manifest of the TV page (installed as an app: full screen, landscape).
export function menuBoardManifestBody(): Record<string, unknown> {
  return {
    name: 'TV-Speisekarte',
    short_name: 'Speisekarte',
    start_url: MENU_BOARD_PATH,
    scope: MENU_BOARD_PATH,
    display: 'fullscreen',
    orientation: 'landscape',
    background_color: '#f3ece0',
    theme_color: '#f3ece0',
    icons: [192, 512].map(size => ({ src: `/icons/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
  };
}
