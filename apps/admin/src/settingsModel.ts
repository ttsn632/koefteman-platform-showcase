import type { SubNavItem } from './ui/SubNav';

// The sections of Einstellungen (v2): one at a time next to the section list, instead of all cards stacked.
export type SettingsSection = 'profile' | 'brand' | 'hours' | 'delivery' | 'alarm' | 'abuse' | 'ads' | 'demo';
export const SETTINGS_SECTIONS: readonly SubNavItem<SettingsSection>[] = [
  { id: 'profile', label: 'Betrieb', icon: 'store' }, { id: 'brand', label: 'Logo und Icon', icon: 'image' },
  { id: 'hours', label: 'Öffnungszeiten', icon: 'hours' }, { id: 'delivery', label: 'Lieferung', icon: 'delivery' },
  { id: 'alarm', label: 'Alarm und Geräte', icon: 'alarm' }, { id: 'abuse', label: 'Missbrauchsschutz', icon: 'shield' },
  { id: 'ads', label: 'Werbetexte', icon: 'promotions' }, { id: 'demo', label: 'Vorführ-Modus', icon: 'hidden' },
];
export const isSettingsSection = (v: string | null): v is SettingsSection => SETTINGS_SECTIONS.some(s => s.id === v);
