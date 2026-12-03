// Applying the theme (themeModel.ts) before React renders (main.tsx) and while the admin runs.
// - The kitchen host (kueche.html) and the Usta app (usta.html) are pinned to light: no system setting or saved choice darkens it.
// - The admin (index.html) shows the person's choice (System, Hell, Dunkel): data-theme on <html> for Hell and
//   Dunkel, none for System (admin-tokens.css then follows prefers-color-scheme); the browser bar follows the theme
//   shown, also when the system switches while System is chosen.
import { useCallback, useEffect, useState } from 'react';
import {
  KITCHEN_THEME_COLOR, THEME_COLORS, clearSavedTheme, resolveTheme, saveThemeChoice, savedThemeChoice, themeAttribute, type ThemeChoice,
} from './themeModel';

const DARK_QUERY = '(prefers-color-scheme: dark)';
const localStore = () => window.localStorage;
const safe = <T,>(read: () => T | null): T | null => { try { return read(); } catch { return null; } };
const systemDark = (win: Pick<Window, 'matchMedia'> | undefined = typeof window === 'undefined' ? undefined : window) => {
  try { return !!win?.matchMedia?.(DARK_QUERY).matches; } catch { return false; }
};

export function applyLightTheme(doc: Document = document, storage: () => Storage | null = localStore) {
  const root = doc.documentElement;
  delete root.dataset.theme;
  root.style.colorScheme = 'only light';
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', KITCHEN_THEME_COLOR);
  clearSavedTheme(safe(storage));
}

export function applyAdminTheme(choice: ThemeChoice, doc: Document = document, dark: boolean = systemDark()) {
  const root = doc.documentElement;
  const attribute = themeAttribute(choice);
  if (attribute) root.dataset.theme = attribute; else delete root.dataset.theme;
  root.style.colorScheme = '';
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[resolveTheme(choice, dark)]);
}

// Before sign-in (main.tsx): the last choice made in this browser; the former per-device key is removed.
export function applyStartTheme(doc: Document = document, storage: () => Storage | null = localStore) {
  const store = safe(storage);
  clearSavedTheme(store);
  applyAdminTheme(savedThemeChoice(store, null), doc);
}

// Before React renders (main.tsx): the admin page (data-app="admin") its theme, every other page (the kitchen host,
// the Usta app) light only.
export function applyPageTheme(doc: Document = document, storage: () => Storage | null = localStore) {
  if (doc.documentElement.dataset.app === 'admin') applyStartTheme(doc, storage); else applyLightTheme(doc, storage);
}

// The signed-in person's choice, applied whenever it or the system setting changes; setChoice saves it for this
// person in this browser.
export function useAdminTheme(userEmail: string | null | undefined) {
  const [choice, setState] = useState<ThemeChoice>(() => savedThemeChoice(safe(localStore), userEmail));
  useEffect(() => { setState(savedThemeChoice(safe(localStore), userEmail)); }, [userEmail]);
  useEffect(() => {
    applyAdminTheme(choice);
    if (choice !== 'system' || typeof window === 'undefined' || !window.matchMedia) return;
    const query = window.matchMedia(DARK_QUERY);
    const onChange = () => applyAdminTheme(choice);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, [choice]);
  const setChoice = useCallback((next: ThemeChoice) => { saveThemeChoice(safe(localStore), userEmail, next); setState(next); }, [userEmail]);
  return [choice, setChoice] as const;
}
