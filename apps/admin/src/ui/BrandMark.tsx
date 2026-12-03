import { useEffect, useState } from 'react';

export type Brand = { name: string; logoUrl?: string | null };

// The first letter or digit of the business name, for the monogram tile when there is no logo.
export function monogram(name: string) {
  return (name.trim().match(/[\p{L}\p{N}]/u)?.[0] ?? '·').toLocaleUpperCase('de-DE');
}

// The monogram tile in the logo red: the business without a logo (next to its name), and each business in the
// switcher menu, where the name stands next to it. Decorative, the name is always there.
export function BrandTile({ name }: { name: string }) {
  return <span className="brand-tile brand-monogram" aria-hidden="true">{monogram(name)}</span>;
}

// The business as the sidebar shows it (the logo settings preview it the same way). With its own logo the logo stands
// on its own, free and at its own proportions (no tile, plate or frame), and carries the name as its alternative text,
// since a logo usually already shows the name. Without one, or when it cannot be loaded, the monogram tile and the name.
export function BrandMark({ name, logoUrl }: Brand) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [logoUrl]);
  if (logoUrl && !broken) return <span className="brand-mark brand-mark-logo"><img className="brand-logo" src={logoUrl} alt={name} onError={() => setBroken(true)} /></span>;
  return <span className="brand-mark"><BrandTile name={name} /><span className="brand-name">{name}</span></span>;
}
