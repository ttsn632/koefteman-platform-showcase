import { ArrowLeft, Bike, ChevronLeft, ChevronRight, CircleUser, Clock, MapPin, Minus, Plus, ShoppingBag, Utensils, X, type LucideIcon } from 'lucide-react';

// The shop's line icons: Lucide (pinned in package.json), the same set as the admin. Size and stroke follow the shop's
// design system "Papier" v2 (docs/DESIGN_SYSTEM.md): 16-22 px, stroke 1.75, drawn in the text colour. An icon is never the
// only label: the control next to it carries visible text or an aria-label.
export const SHOP_ICONS = {
  back: ArrowLeft,
  pickup: ShoppingBag,
  delivery: Bike,
  account: CircleUser,
  cart: ShoppingBag,
  clock: Clock,
  address: MapPin,
  minus: Minus,
  plus: Plus,
  prev: ChevronLeft,
  next: ChevronRight,
  food: Utensils,
  close: X,
} satisfies Record<string, LucideIcon>;
export type ShopIconName = keyof typeof SHOP_ICONS;

export function ShopIcon({ name, size = 20, className }: { name: ShopIconName; size?: number; className?: string }) {
  const Icon = SHOP_ICONS[name];
  return <Icon className={className ? `shop-icon ${className}` : 'shop-icon'} size={size} strokeWidth={1.75} aria-hidden="true" focusable="false" />;
}
