// Light and dark (admin redesign, stage 1): the admin (index.html) follows the system setting unless the person chose
// Hell or Dunkel in the user menu; the choice is saved per user in this browser (one key per sign-in e-mail), so two
// people sharing a laptop keep their own. Before anyone is signed in the admin uses the last choice made in this
// browser. The kitchen host (kueche.koefteman.example) stays light whatever the system says (useTheme.ts applyLightTheme):
// it is redesigned in a later stage with its own high-contrast variant (docs/DESIGN_SYSTEM.md, "Stufenplan").
// The operating density ("Betrieb") makes the kitchen and delivery boards readable at a distance and with one hand.
import type { Role, View } from './roleModel';

export type Density = 'standard' | 'betrieb';
export type ThemeChoice = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

export const THEME_CHOICES: readonly { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' }, { value: 'light', label: 'Hell' }, { value: 'dark', label: 'Dunkel' },
];

// Where the former per-device choice (System, Hell, Dunkel; removed 13.11.2026) was saved; only read to remove it.
export const legacyThemeKey = 'koefteman-admin-theme';
// The choice of one person (by sign-in e-mail, lower case), and the last choice made in this browser.
export const themeKeyPrefix = 'koefteman-admin-theme:';
export const lastThemeKey = 'koefteman-admin-theme-last';
export const themeKey = (userEmail: string) => `${themeKeyPrefix}${userEmail.trim().toLowerCase()}`;

type ClearStorage = Pick<Storage, 'removeItem'>;
type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem'>;

// Storage can be missing or throw (private mode, blocked site data); the theme then follows the system.
export function clearSavedTheme(storage: ClearStorage | null | undefined) {
  try { storage?.removeItem(legacyThemeKey); } catch {}
}

export const isThemeChoice = (value: unknown): value is ThemeChoice => value === 'system' || value === 'light' || value === 'dark';

// The person's choice; without a signed-in person the last choice made in this browser; System otherwise.
export function savedThemeChoice(storage: ReadStorage | null | undefined, userEmail: string | null | undefined): ThemeChoice {
  try {
    const value = storage?.getItem(userEmail ? themeKey(userEmail) : lastThemeKey);
    return isThemeChoice(value) ? value : 'system';
  } catch { return 'system'; }
}

export function saveThemeChoice(storage: WriteStorage | null | undefined, userEmail: string | null | undefined, choice: ThemeChoice) {
  try {
    if (userEmail) storage?.setItem(themeKey(userEmail), choice);
    storage?.setItem(lastThemeKey, choice);
  } catch {}
}

// The theme a choice shows: System follows the operating system.
export const resolveTheme = (choice: ThemeChoice, systemDark: boolean): Theme => choice === 'system' ? (systemDark ? 'dark' : 'light') : choice;

// The attribute on <html> (admin-tokens.css): none for System, so prefers-color-scheme decides.
export const themeAttribute = (choice: ThemeChoice): Theme | undefined => choice === 'system' ? undefined : choice;

// The browser bar takes the colour of the page (--color-surface of the theme shown). The kitchen host keeps white.
export const THEME_COLORS: Record<Theme, string> = { light: '#f6f5f2', dark: '#0e0e11' };
export const KITCHEN_THEME_COLOR = '#ffffff';

// Operating mode on the kitchen and delivery boards, and for the kitchen and driver roles everywhere.
export function densityFor(view: View, role: Role | null | undefined): Density {
  return view === 'kitchen' || view === 'delivery' || view === 'theke' ? 'betrieb' : navDensityFor(role);
}

// The sidebar follows the role only, so it keeps the same size on every page (the boards enlarge just the page).
export function navDensityFor(role: Role | null | undefined): Density {
  return role === 'kitchen' || role === 'driver' ? 'betrieb' : 'standard';
}
