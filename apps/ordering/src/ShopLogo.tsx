import { useState } from 'react';
import { currentShopBrand } from './shopBrand';

// The business's logo top left (shopBrand.ts); without a logo, or when it cannot be loaded, its name as a wordmark.
// fallbackName: the name the page itself loaded, shown when the brand could not be loaded.
export function ShopLogo({ decorative = false, fallbackName = '' }: { decorative?: boolean; fallbackName?: string }) {
  const brand = currentShopBrand();
  const { logoSrc } = brand;
  const name = brand.name || fallbackName;
  const [failed, setFailed] = useState(false);
  if (logoSrc && !failed) return <img className="site-logo" src={logoSrc} alt={decorative ? '' : name} onError={() => setFailed(true)} />;
  return <span className="site-logo site-wordmark" aria-hidden={decorative || undefined}>{name}</span>;
}

// "<name> Startseite" and similar labels of the logo link; fallbackName as in ShopLogo.
export const brandLabel = (suffix: string, fallbackName = '') => [currentShopBrand().name || fallbackName, suffix].filter(Boolean).join(' ');
