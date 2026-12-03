import { useSyncExternalStore } from 'react';

// Screen widths of the admin shell (ui/AppShell.tsx): wide from 1200 px (full sidebar), phone up to 640 px (drawer).
export const WIDE_QUERY = '(min-width: 1200px)';
export const PHONE_QUERY = '(max-width: 640px)';
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    listener => { const q = window.matchMedia?.(query); q?.addEventListener('change', listener); return () => q?.removeEventListener('change', listener); },
    () => !!window.matchMedia?.(query).matches,
    () => false,
  );
}
